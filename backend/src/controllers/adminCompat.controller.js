const prisma = require('../config/database');
const {
  HOUR,
  DAY,
  round6,
  coinStatus,
  unifiedId,
  parseRequestId,
  historyEntry,
  asHistory,
  coinUser,
  mapDeposit,
  mapSell,
  mapWithdrawal,
  mapWalletAdjustment,
  buildTimeline,
  parseDateRange,
  parseListParams,
  sendCsv,
  walletSnapshot,
  loadSettings,
  persistSettings,
  cleanSettingsPatch,
  checkWallets,
  diffSettings,
  RISKY_SETTINGS,
} = require('../utils/adminCompat');
const { writeAudit } = require('../utils/auditLog');
const { verifyStepUp } = require('../utils/adminSecurity');
const { generateWalletSeal, verifyWalletIntegrity, isWalletModified } = require('../utils/walletSecurity');

const IST_OFFSET_MS = 330 * 60 * 1000;
const STEP = { hour: HOUR, day: DAY, week: 7 * DAY };
const PRESET_DAYS = { today: 1, '7d': 7, '30d': 30, '90d': 90 };

function httpError(statusCode, message, extra = {}) {
  const error = new Error(message);
  error.statusCode = statusCode;
  Object.assign(error, extra);
  return error;
}

function fail(res, error, fallback = 'Server error') {
  if (error?.statusCode) {
    const payload = { error: error.message };
    if (error.twoFactorRequired !== undefined) payload.twoFactorRequired = error.twoFactorRequired;
    if (error.payload) Object.assign(payload, error.payload);
    return res.status(error.statusCode).json(payload);
  }
  console.error(fallback, error);
  return res.status(500).json({ error: fallback });
}

function istDay(date) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function istMidnight(ymd) {
  return new Date(`${ymd}T00:00:00.000+05:30`);
}

function parseDay(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) return null;
  const date = istMidnight(ymd);
  return !Number.isNaN(date.getTime()) && istDay(date) === ymd ? date : null;
}

function resolveRange(query, now) {
  const range = String(query.range || '7d');
  let from;
  let to = now;
  let days;
  if (range === 'custom') {
    from = parseDay(query.from);
    const lastDay = parseDay(query.to);
    if (!from || !lastDay) return { error: 'Choose a start and an end date' };
    const end = lastDay.getTime() + DAY;
    if (from > now) return { error: 'The start date is in the future' };
    if (end <= from.getTime()) return { error: 'The end date is before the start date' };
    days = Math.round((end - from.getTime()) / DAY);
    if (days > 366) return { error: 'Choose a range of a year or less' };
    to = new Date(Math.min(now.getTime(), end - 1));
  } else {
    days = PRESET_DAYS[range];
    if (!days) return { error: 'Unknown range' };
    from = new Date(istMidnight(istDay(now)).getTime() - (days - 1) * DAY);
  }
  const shift = days * DAY;
  return {
    range,
    from,
    to,
    prevFrom: new Date(from.getTime() - shift),
    prevTo: new Date(to.getTime() - shift),
    bucket: to - from <= 2 * DAY ? 'hour' : to - from <= 31 * DAY ? 'day' : 'week',
  };
}

function bucketList(from, to, bucket) {
  const list = [];
  for (let start = from.getTime(); start <= to.getTime(); start += STEP[bucket]) {
    const iso = new Date(start + IST_OFFSET_MS).toISOString();
    list.push({
      start,
      key: bucket === 'hour' ? `${iso.slice(0, 10)} ${iso.slice(11, 13)}:00` : iso.slice(0, 10),
    });
  }
  return list;
}

function doneAt(row) {
  return row.processedAt || row.reviewedAt || row.updatedAt || row.createdAt;
}

function inrOf(row, fallbackRate) {
  if (row.inrAmount != null) return Number(row.inrAmount);
  const rate = row.rate != null ? Number(row.rate) : Number(fallbackRate || 0);
  return Number(row.amount || 0) * rate;
}

// ── Dashboard analytics ───────────────────────────────────────────────────
exports.getAnalytics = async (req, res) => {
  const now = new Date();
  const range = resolveRange(req.query, now);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to, prevFrom, prevTo, bucket } = range;

  try {
    const settings = await loadSettings();
    const [deposits, sells, withdrawals, users, openDeposits, openSells, openWithdrawals, referrals, walletTotals] = await Promise.all([
      prisma.deposit.findMany({ where: { status: { in: ['APPROVED', 'REJECTED'] }, updatedAt: { gte: prevFrom } } }),
      prisma.sell.findMany({ where: { status: { in: ['APPROVED', 'REJECTED'] }, updatedAt: { gte: prevFrom } } }),
      prisma.withdrawal.findMany({ where: { status: { in: ['APPROVED', 'REJECTED'] }, updatedAt: { gte: prevFrom } } }),
      prisma.user.findMany({ where: { createdAt: { gte: prevFrom } }, select: { id: true, fullName: true, phone: true, email: true, createdAt: true } }),
      prisma.deposit.findMany({ where: { status: 'PENDING' }, select: { amount: true, createdAt: true } }),
      prisma.sell.findMany({ where: { status: { in: ['PENDING', 'PROCESSING'] } }, select: { amount: true, inrAmount: true, rate: true, status: true, createdAt: true } }),
      prisma.withdrawal.findMany({ where: { status: { in: ['PENDING', 'PROCESSING'] } }, select: { amount: true, status: true, createdAt: true } }),
      prisma.referral.aggregate({ where: { createdAt: { gte: prevFrom } }, _sum: { rewardAmount: true } }),
      prisma.user.aggregate({ _sum: { walletBalance: true } }),
    ]);
    const holders = await prisma.user.count({ where: { walletBalance: { gt: 0 } } });

    const completed = [
      ...deposits.map((row) => ({ row, queue: 'DEPOSIT' })),
      ...sells.map((row) => ({ row, queue: 'SELL' })),
      ...withdrawals.map((row) => ({ row, queue: 'WITHDRAW' })),
    ].filter(({ row }) => {
      const at = doneAt(row);
      return at >= prevFrom && at <= to;
    });

    const totals = new Map();
    for (const { row, queue } of completed) {
      const at = doneAt(row);
      const period = at >= from ? 'cur' : 'prev';
      const status = coinStatus(row.status);
      const key = `${period}|${queue}|${status}`;
      const current = totals.get(key) || { count: 0, amount: 0, inr: 0 };
      current.count += 1;
      current.amount += Number(row.amount || 0);
      current.inr += queue === 'SELL' ? inrOf(row, settings.rate) : 0;
      totals.set(key, current);
    }
    const totalOf = (period, queue, status, field = 'amount') => totals.get(`${period}|${queue}|${status}`)?.[field] || 0;
    const both = (fn) => ({ cur: fn('cur'), prev: fn('prev') });

    const depositsCur = both((period) => totalOf(period, 'DEPOSIT', 'SUCCESS'));
    const sellsCur = both((period) => totalOf(period, 'SELL', 'SUCCESS'));
    const cryptoCur = both((period) => totalOf(period, 'WITHDRAW', 'SUCCESS'));
    const withdrawalsCur = {
      cur: sellsCur.cur + cryptoCur.cur,
      prev: sellsCur.prev + cryptoCur.prev,
    };
    const rejections = both((period) => (
      totalOf(period, 'DEPOSIT', 'FAILED', 'count')
      + totalOf(period, 'SELL', 'FAILED', 'count')
      + totalOf(period, 'WITHDRAW', 'FAILED', 'count')
    ));

    const userCounts = { cur: 0, prev: 0 };
    for (const user of users) {
      if (user.createdAt >= from && user.createdAt <= to) userCounts.cur += 1;
      else if (user.createdAt >= prevFrom && user.createdAt <= prevTo) userCounts.prev += 1;
    }

    const pendingInr = openSells.reduce((sum, row) => sum + inrOf(row, settings.rate), 0);
    const pendingDepositUsdt = openDeposits.reduce((sum, row) => sum + Number(row.amount || 0), 0);

    const kpis = {
      depositVolume: depositsCur,
      withdrawalVolume: withdrawalsCur,
      sellVolume: sellsCur,
      cryptoWithdrawalVolume: cryptoCur,
      inrPaid: both((period) => totalOf(period, 'SELL', 'SUCCESS', 'inr')),
      netFlow: { cur: depositsCur.cur - withdrawalsCur.cur, prev: depositsCur.prev - withdrawalsCur.prev },
      newUsers: userCounts,
      commissions: both((period) => (period === 'cur' ? Number(referrals._sum.rewardAmount || 0) : 0)),
      agentCommissions: { cur: 0, prev: 0 },
      rejections,
    };

    const snapshot = {
      pendingInr: round6(pendingInr),
      openSells: openSells.length,
      openWithdrawals: openWithdrawals.length,
      pendingDeposits: openDeposits.length,
      pendingDepositUsdt: round6(pendingDepositUsdt),
      userBalances: round6(walletTotals._sum.walletBalance || 0),
      agentOwed: 0,
      balanceHolders: holders,
    };

    const outcomes = {
      DEPOSIT: { completed: totalOf('cur', 'DEPOSIT', 'SUCCESS', 'count'), rejected: totalOf('cur', 'DEPOSIT', 'FAILED', 'count'), open: snapshot.pendingDeposits },
      SELL: { completed: totalOf('cur', 'SELL', 'SUCCESS', 'count'), rejected: totalOf('cur', 'SELL', 'FAILED', 'count'), open: snapshot.openSells },
      WITHDRAW: { completed: totalOf('cur', 'WITHDRAW', 'SUCCESS', 'count'), rejected: totalOf('cur', 'WITHDRAW', 'FAILED', 'count'), open: snapshot.openWithdrawals },
    };

    const startTime = from.getTime();
    const stepMs = STEP[bucket];
    const series = bucketList(from, to, bucket).map(({ start, key }) => ({
      key,
      ...(bucket === 'week' && { end: istDay(new Date(Math.min(start + STEP.week - 1, to.getTime()))) }),
      deposits: 0,
      withdrawals: 0,
      signups: 0,
    }));
    for (const { row, queue } of completed) {
      if (coinStatus(row.status) !== 'SUCCESS') continue;
      const index = Math.floor((doneAt(row) - startTime) / stepMs);
      if (!series[index]) continue;
      if (queue === 'DEPOSIT') series[index].deposits += Number(row.amount || 0);
      else series[index].withdrawals += Number(row.amount || 0);
    }
    for (const user of users) {
      if (user.createdAt < from || user.createdAt > to) continue;
      const index = Math.floor((user.createdAt - startTime) / stepMs);
      if (series[index]) series[index].signups += 1;
    }
    series.forEach((point) => {
      point.deposits = round6(point.deposits);
      point.withdrawals = round6(point.withdrawals);
    });

    const byUser = new Map();
    for (const { row, queue } of completed) {
      if (coinStatus(row.status) !== 'SUCCESS' || doneAt(row) < from) continue;
      const entry = byUser.get(row.userId) || { userId: row.userId, deposits: 0, withdrawals: 0, sells: 0 };
      if (queue === 'DEPOSIT') entry.deposits += Number(row.amount || 0);
      else if (queue === 'SELL') entry.sells += Number(row.amount || 0);
      else entry.withdrawals += Number(row.amount || 0);
      byUser.set(row.userId, entry);
    }
    const topRows = [...byUser.values()]
      .map((entry) => ({ ...entry, volume: entry.deposits + entry.withdrawals + entry.sells }))
      .sort((left, right) => right.volume - left.volume || left.userId - right.userId)
      .slice(0, 5);
    const topIds = topRows.map((row) => row.userId);
    const topUsers = topIds.length
      ? await prisma.user.findMany({ where: { id: { in: topIds } }, select: { id: true, fullName: true, phone: true } })
      : [];
    const topMap = new Map(topUsers.map((user) => [user.id, user]));
    const top = topRows.map((row) => ({
      _id: String(row.userId),
      deposits: round6(row.deposits),
      withdrawals: round6(row.withdrawals),
      sells: round6(row.sells),
      volume: round6(row.volume),
      user: topMap.has(row.userId)
        ? { fullName: topMap.get(row.userId).fullName, mobile: topMap.get(row.userId).phone }
        : null,
    }));

    const staleBefore = new Date(now.getTime() - HOUR);
    const staleDeposits = openDeposits.filter((row) => row.createdAt < staleBefore).length;
    const staleSellsPending = openSells.filter((row) => row.status === 'PENDING' && row.createdAt < staleBefore).length;
    const staleSellsProcessing = openSells.filter((row) => row.status === 'PROCESSING' && row.createdAt < staleBefore).length;
    const staleWithdrawalsPending = openWithdrawals.filter((row) => row.status === 'PENDING' && row.createdAt < staleBefore).length;
    const staleWithdrawalsProcessing = openWithdrawals.filter((row) => row.status === 'PROCESSING' && row.createdAt < staleBefore).length;
    const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
    const attention = [];
    if (staleSellsProcessing) attention.push({ level: 'critical', text: `${plural(staleSellsProcessing, 'sell')} claimed over an hour ago but not finished`, href: '/admin/sells?status=PROCESSING' });
    if (staleWithdrawalsProcessing) attention.push({ level: 'critical', text: `${plural(staleWithdrawalsProcessing, 'withdrawal')} claimed over an hour ago but not finished`, href: '/admin/withdrawals?status=PROCESSING' });
    if (staleSellsPending) attention.push({ level: 'warning', text: `${plural(staleSellsPending, 'sell')} waiting over an hour`, href: '/admin/sells' });
    if (staleWithdrawalsPending) attention.push({ level: 'warning', text: `${plural(staleWithdrawalsPending, 'withdrawal')} waiting over an hour`, href: '/admin/withdrawals' });
    if (staleDeposits) attention.push({ level: 'warning', text: `${plural(staleDeposits, 'deposit')} waiting over an hour`, href: '/admin/deposits' });
    if (rejections.cur >= 3 && rejections.cur >= 2 * Math.max(rejections.prev, 1)) {
      attention.push({ level: 'warning', text: `Rejections are up: ${rejections.cur} vs ${rejections.prev} in the previous period`, href: '/admin/transactions?status=FAILED' });
    }

    const openAll = [
      ...openDeposits.map((row) => ({ type: 'DEPOSIT', amount: row.amount, createdAt: row.createdAt })),
      ...openSells.map((row) => ({ type: 'SELL', amount: row.amount, createdAt: row.createdAt })),
      ...openWithdrawals.map((row) => ({ type: 'WITHDRAW', amount: row.amount, createdAt: row.createdAt })),
    ].sort((left, right) => left.createdAt - right.createdAt);

    return res.json({
      range: { range: range.range, from, to, prevFrom, prevTo, bucket },
      kpis,
      snapshot,
      outcomes,
      series,
      topUsers: top,
      attention,
      oldestPending: openAll[0] || null,
    });
  } catch (error) {
    console.error('Analytics error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

// ── Dashboard cards & queues ──────────────────────────────────────────────
exports.getStats = async (req, res) => {
  try {
    const [users, pendingDeposits, pendingSells, pendingWithdrawals, recentDeposits, recentSells, recentWithdrawals] = await Promise.all([
      prisma.user.count(),
      prisma.deposit.count({ where: { status: 'PENDING' } }),
      prisma.sell.count({ where: { status: 'PENDING' } }),
      prisma.withdrawal.count({ where: { status: 'PENDING' } }),
      prisma.deposit.findMany({ take: 5, orderBy: { createdAt: 'desc' }, include: { user: true } }),
      prisma.sell.findMany({ take: 5, orderBy: { createdAt: 'desc' }, include: { user: true } }),
      prisma.withdrawal.findMany({ take: 5, orderBy: { createdAt: 'desc' }, include: { user: true } }),
    ]);
    const recentActivity = [
      ...recentDeposits.map(mapDeposit),
      ...recentSells.map(mapSell),
      ...recentWithdrawals.map(mapWithdrawal),
    ].sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt)).slice(0, 5);
    return res.json({ users, deposits: pendingDeposits, sells: pendingSells, withdrawals: pendingWithdrawals, recentActivity });
  } catch (error) {
    console.error('Stats error:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};

exports.getQueueSummary = async (req, res) => {
  try {
    const [deposits, sells, withdrawals, processingSells, processingWithdrawals, latestDeposits, latestSells, latestWithdrawals, oldestDeposit, oldestSell, oldestWithdrawal] = await Promise.all([
      prisma.deposit.count({ where: { status: 'PENDING' } }),
      prisma.sell.count({ where: { status: 'PENDING' } }),
      prisma.withdrawal.count({ where: { status: 'PENDING' } }),
      prisma.sell.count({ where: { status: 'PROCESSING' } }),
      prisma.withdrawal.count({ where: { status: 'PROCESSING' } }),
      prisma.deposit.findMany({ where: { status: 'PENDING' }, take: 8, orderBy: { createdAt: 'desc' }, include: { user: true } }),
      prisma.sell.findMany({ where: { status: 'PENDING' }, take: 8, orderBy: { createdAt: 'desc' }, include: { user: true } }),
      prisma.withdrawal.findMany({ where: { status: 'PENDING' }, take: 8, orderBy: { createdAt: 'desc' }, include: { user: true } }),
      prisma.deposit.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
      prisma.sell.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
      prisma.withdrawal.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    const latest = [
      ...latestDeposits.map(mapDeposit),
      ...latestSells.map(mapSell),
      ...latestWithdrawals.map(mapWithdrawal),
    ].sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt)).slice(0, 8);
    const oldestPendingAt = [oldestDeposit, oldestSell, oldestWithdrawal]
      .filter(Boolean)
      .map((row) => row.createdAt)
      .sort((left, right) => left - right)[0] || null;
    return res.json({
      counts: {
        deposits,
        sells,
        withdrawals,
        processing: processingSells + processingWithdrawals,
        agentWithdrawals: 0,
      },
      latest,
      oldestPendingAt,
    });
  } catch (error) {
    console.error('Queue summary error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.getHealth = async (req, res) => {
  let database;
  const started = Date.now();
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out')), 5000)),
    ]);
    database = { ok: true, latencyMs: Date.now() - started };
  } catch {
    database = { ok: false };
  }

  const smsConfigured = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_NUMBER);
  let lastDepositAt = null;
  let lastSignupAt = null;
  if (database.ok) {
    try {
      const [deposit, signup] = await Promise.all([
        prisma.deposit.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
        prisma.user.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      ]);
      lastDepositAt = deposit?.createdAt || null;
      lastSignupAt = signup?.createdAt || null;
    } catch {
      // The status remains useful even if the two lookups fail.
    }
  }
  const status = !database.ok ? 'down' : !smsConfigured ? 'degraded' : 'operational';
  return res.status(database.ok ? 200 : 503).json({
    status,
    checks: { database, sms: { ok: smsConfigured, configured: smsConfigured } },
    lastDepositAt,
    lastSignupAt,
    checkedAt: new Date(),
  });
};

// ── Unified transactions list ─────────────────────────────────────────────
function userSearchOr(q) {
  return [
    { phone: { contains: q, mode: 'insensitive' } },
    { fullName: { contains: q, mode: 'insensitive' } },
    { email: { contains: q, mode: 'insensitive' } },
    { referralCode: { contains: q, mode: 'insensitive' } },
  ];
}

function transactionSearch(rowFields, q) {
  const or = rowFields.map((field) => ({ [field]: { contains: q, mode: 'insensitive' } }));
  or.push({ user: { OR: userSearchOr(q) } });
  if (/^\d+$/.test(q)) or.push({ id: Number(q) });
  const parsed = parseRequestId(q);
  if (parsed) or.push({ id: parsed.id });
  return or;
}

function transactionWhere(kind, query, includeStatus = false) {
  const where = {};
  if (includeStatus) {
    const statuses = String(query.status || '')
      .split(',')
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean)
      .map((status) => {
        if (status === 'SUCCESS') return 'APPROVED';
        if (status === 'FAILED') return 'REJECTED';
        return status;
      });
    if (statuses.length) where.status = { in: statuses };
  }
  const dateRange = parseDateRange(query);
  if (dateRange) where.createdAt = dateRange;
  if (query.userId) {
    const id = Number(query.userId);
    if (Number.isFinite(id)) where.userId = id;
  }
  if (query.q) {
    const q = String(query.q).trim();
    if (kind === 'deposit') where.OR = transactionSearch(['referenceId', 'txHash', 'depositId'], q);
    else if (kind === 'sell') where.OR = transactionSearch(['referenceId', 'payoutRef', 'accountNo', 'ifsc', 'payeeName'], q);
    else where.OR = transactionSearch(['referenceId', 'payoutRef', 'walletAddress'], q);
  }
  return where;
}

exports.getTransactions = async (req, res) => {
  try {
    const params = parseListParams(req.query, { sortable: ['createdAt', 'amount'] });
    const types = String(req.query.type || '').split(',').map((value) => value.trim().toUpperCase()).filter(Boolean);
    const channel = String(req.query.channel || '').toUpperCase();
    const wantedStatuses = String(req.query.status || '').split(',').map((value) => value.trim().toUpperCase()).filter(Boolean);
    const wantsDeposit = types.includes('DEPOSIT');
    const wantsSell = types.includes('SELL');
    const wantsWithdraw = types.includes('WITHDRAW') || types.includes('WITHDRAWAL');
    const wantsAdjustment = types.includes('ADMIN_CREDIT') || types.includes('ADMIN_DEBIT');

    const queryDeposits = !channel && (!types.length || wantsDeposit);
    const querySells = channel !== 'CRYPTO' && (!types.length || wantsSell);
    const queryWithdrawals = channel !== 'BANK' && (!types.length || wantsSell || wantsWithdraw);
    const queryAdjustments = !channel && (!types.length || wantsAdjustment);

    const adjustmentWhere = {
      AND: [{ OR: [{ source: 'ADJUSTMENT' }, { kind: 'ADJUSTMENT' }] }],
    };
    const dateRange = parseDateRange(req.query);
    if (dateRange) adjustmentWhere.createdAt = dateRange;
    if (req.query.userId && Number.isFinite(Number(req.query.userId))) adjustmentWhere.userId = Number(req.query.userId);
    if (req.query.q) {
      adjustmentWhere.AND.push({ OR: transactionSearch(['remarks', 'referenceId', 'note'], String(req.query.q).trim()) });
    }

    const [deposits, sells, withdrawals, adjustments] = await Promise.all([
      queryDeposits
        ? prisma.deposit.findMany({
          where: transactionWhere('deposit', req.query),
          orderBy: { createdAt: 'desc' },
          take: 10000,
          include: { user: true },
        })
        : [],
      querySells
        ? prisma.sell.findMany({
          where: transactionWhere('sell', req.query),
          orderBy: { createdAt: 'desc' },
          take: 10000,
          include: { user: true },
        })
        : [],
      queryWithdrawals
        ? prisma.withdrawal.findMany({
          where: transactionWhere('withdrawal', req.query),
          orderBy: { createdAt: 'desc' },
          take: 10000,
          include: { user: true },
        })
        : [],
      queryAdjustments
        ? prisma.walletHistory.findMany({
          where: adjustmentWhere,
          orderBy: { createdAt: 'desc' },
          take: 10000,
          include: { user: true },
        })
        : [],
    ]);

    let rows = [
      ...deposits.map(mapDeposit),
      ...sells.map(mapSell),
      ...withdrawals.map(mapWithdrawal),
      ...adjustments.map(mapWalletAdjustment),
    ];

    // Type filtering is done in the queries, but an adjustment row must still match the
    // exact credit/debit type that was requested.
    if (wantsAdjustment && (types.includes('ADMIN_CREDIT') || types.includes('ADMIN_DEBIT'))) {
      rows = rows.filter((row) => row.type === 'ADMIN_CREDIT' || row.type === 'ADMIN_DEBIT'
        ? types.includes(row.type)
        : !types.includes('ADMIN_CREDIT') && !types.includes('ADMIN_DEBIT'));
    }

    const statusCounts = {};
    for (const row of rows) {
      if (row.type === 'ADMIN_CREDIT' || row.type === 'ADMIN_DEBIT') continue;
      statusCounts[row.status] = (statusCounts[row.status] || 0) + 1;
    }

    if (wantedStatuses.length) {
      rows = rows.filter((row) => wantedStatuses.includes(row.status));
    }

    rows.sort((left, right) => {
      const direction = params.sortDesc ? -1 : 1;
      const leftValue = params.sortKey === 'amount' ? left.amount : new Date(left.createdAt).getTime();
      const rightValue = params.sortKey === 'amount' ? right.amount : new Date(right.createdAt).getTime();
      return (leftValue - rightValue) * direction || (left._id < right._id ? -1 : 1);
    });

    if (params.csv) {
      await writeAudit(req, {
        action: 'EXPORT_CSV',
        targetType: 'transaction',
        summary: `Exported ${rows.length} transactions`,
      });
      return sendCsv(res, `transactions-${new Date().toISOString().slice(0, 10)}.csv`, [
        { label: 'Transaction ID', value: (row) => row._id },
        { label: 'Reference', value: (row) => row.depositId },
        { label: 'Type', value: (row) => row.kind },
        { label: 'Status', value: (row) => row.status },
        { label: 'Amount (USDT)', value: (row) => row.amount },
        { label: 'Rate (INR/USDT)', value: (row) => row.rate ?? '' },
        { label: 'INR payout', value: (row) => row.inrAmount ?? '' },
        { label: 'User name', value: (row) => row.user?.fullName || '' },
        { label: 'User mobile', value: (row) => (row.user?.mobile ? `+91 ${row.user.mobile}` : '') },
        { label: 'User email', value: (row) => row.user?.email || '' },
        { label: 'Network', value: (row) => row.network || '' },
        { label: 'Txid', value: (row) => row.txnId || '' },
        { label: 'Payee', value: (row) => row.bankDetails?.payeeName || '' },
        { label: 'Account no', value: (row) => row.bankDetails?.accountNo || '' },
        { label: 'IFSC', value: (row) => row.bankDetails?.ifsc || '' },
        { label: 'Wallet address', value: (row) => (row.kind === 'WITHDRAW' ? row.address || '' : '') },
        { label: 'UTR / Txid', value: (row) => row.payoutRef || '' },
        { label: 'Processed by', value: (row) => row.processedBy?.email || '' },
        { label: 'Remark', value: (row) => row.description || '' },
        { label: 'Created at', value: (row) => row.createdAt },
        { label: 'Processed at', value: (row) => row.processedAt || '' },
      ], rows);
    }

    const total = rows.length;
    const pageRows = rows.slice(params.skip, params.skip + params.pageSize);
    const payload = { rows: pageRows, total, page: params.page, pageSize: params.pageSize };
    if (req.query.counts === '1') payload.statusCounts = statusCounts;
    return res.json(payload);
  } catch (error) {
    console.error('Transactions error:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};

// ── Request detail & actions ──────────────────────────────────────────────
async function loadRequest(kind, id) {
  if (kind === 'deposit') return prisma.deposit.findUnique({ where: { id }, include: { user: true } });
  if (kind === 'sell') return prisma.sell.findUnique({ where: { id }, include: { user: true } });
  if (kind === 'withdrawal') return prisma.withdrawal.findUnique({ where: { id }, include: { user: true } });
  return null;
}

function mapRequest(kind, row) {
  if (kind === 'deposit') return mapDeposit(row);
  if (kind === 'sell') return mapSell(row);
  return mapWithdrawal(row);
}

function txidCheck(raw, network) {
  const txid = String(raw || '').replace(/\s/g, '').toLowerCase();
  const net = String(network || '').toUpperCase();
  if (!txid) return { ok: false, error: 'Please enter the transaction hash (Txid).' };
  const evm = net === 'ERC20' || net === 'BEP20' || net === 'BSC';
  const pattern = net === 'TRC20' ? /^[0-9a-f]{64}$/ : evm ? /^0x[0-9a-f]{64}$/ : null;
  if (!pattern) return { ok: false, error: `Unsupported network "${network || 'none'}".` };
  const body = evm ? txid.slice(2) : txid;
  const repeated = /^([0-9a-f]{1,8})\1+$/.test(body);
  if (!pattern.test(txid) || new Set(body).size < 6 || repeated) {
    return {
      ok: false,
      error: net === 'TRC20'
        ? 'Enter a valid TRC20 transaction hash (64 hex characters, without 0x).'
        : `Enter a valid ${net} transaction hash (0x followed by 64 hex characters).`,
    };
  }
  return { ok: true, ref: txid };
}

function payoutRefRule(row) {
  if (row.network === 'BANK' || (!row.network && row.accountNo)) {
    return {
      field: 'UTR',
      label: 'Bank reference (UTR) of the transfer',
      normalize: (value) => String(value || '').replace(/\s/g, '').toUpperCase(),
      validate: (value) => (/^[A-Z0-9]{6,30}$/.test(value)
        ? { ok: true, ref: value }
        : { ok: false, error: 'Enter the bank reference (UTR) of the transfer: 6-30 letters or digits' }),
    };
  }
  return {
    field: 'TXID',
    label: `${row.network || 'Chain'} transaction hash`,
    normalize: (value) => String(value || '').replace(/\s/g, '').toLowerCase(),
    validate: (value) => txidCheck(value, row.network),
  };
}

async function assertStepUp(req, confirm) {
  const result = await verifyStepUp(req.admin.id, confirm || {}, req);
  if (!result.ok) throw httpError(result.status, result.error, { twoFactorRequired: result.twoFactorRequired });
  return result;
}

async function awardReferral(userId, admin) {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, phone: true, referredBy: true } });
    if (!user?.referredBy) return;
    const referrer = await prisma.user.findUnique({ where: { referralCode: user.referredBy }, select: { id: true, phone: true } });
    if (!referrer || referrer.id === user.id) return;
    const existing = await prisma.referral.findFirst({ where: { referrerId: referrer.id, referredUserId: user.id } });
    if (existing) return;
    const setting = await prisma.systemSetting.findUnique({ where: { key: 'referral_reward_amount' } });
    const rewardAmount = setting ? Number.parseFloat(setting.value) : 5;
    if (!Number.isFinite(rewardAmount) || rewardAmount <= 0) return;
    await prisma.$transaction(async (tx) => {
      const referral = await tx.referral.create({ data: { referrerId: referrer.id, referredUserId: user.id, rewardAmount } });
      const before = await tx.user.findUnique({ where: { id: referrer.id }, select: { walletBalance: true } });
      const balanceBefore = Number(before?.walletBalance || 0);
      const balanceAfter = balanceBefore + rewardAmount;
      await tx.user.update({ where: { id: referrer.id }, data: { walletBalance: balanceAfter } });
      await tx.walletHistory.create({
        data: {
          userId: referrer.id,
          type: 'CREDIT',
          source: 'REFERRAL',
          amount: rewardAmount,
          balanceBefore,
          balanceAfter,
          remarks: `Referral reward for ${user.phone}`,
          referenceId: `REF-${referral.id}`,
          adminId: admin?.id || null,
          adminEmail: admin?.email || null,
        },
      });
    });
  } catch (err) {
    console.error('Referral reward error:', err.message);
  }
}

async function creditWallet(tx, { userId, amount, source, remarks, referenceId, admin }) {
  const numeric = round6(amount);
  const user = await tx.user.findUnique({ where: { id: userId }, select: { walletBalance: true } });
  if (!user) throw httpError(404, 'User not found');
  const balanceBefore = Number(user.walletBalance || 0);
  const balanceAfter = balanceBefore + numeric;
  await tx.user.update({ where: { id: userId }, data: { walletBalance: balanceAfter } });
  await tx.walletHistory.create({
    data: {
      userId,
      type: 'CREDIT',
      source,
      amount: numeric,
      balanceBefore,
      balanceAfter,
      remarks: remarks || null,
      referenceId: referenceId || null,
      adminId: admin?.id || null,
      adminEmail: admin?.email || null,
    },
  });
  return { balanceBefore, balanceAfter };
}

async function debitWallet(tx, { userId, amount, source, remarks, referenceId, admin }) {
  const numeric = round6(amount);
  const user = await tx.user.findUnique({ where: { id: userId }, select: { walletBalance: true } });
  if (!user) throw httpError(404, 'User not found');
  const balanceBefore = Number(user.walletBalance || 0);
  if (balanceBefore < numeric) {
    throw httpError(409, `The user only has ${round6(balanceBefore)} USDT available, so ${numeric} USDT can't be taken. Debit what's left with a wallet adjustment instead.`);
  }
  const balanceAfter = balanceBefore - numeric;
  await tx.user.update({ where: { id: userId }, data: { walletBalance: balanceAfter } });
  await tx.walletHistory.create({
    data: {
      userId,
      type: 'DEBIT',
      source,
      amount: numeric,
      balanceBefore,
      balanceAfter,
      remarks: remarks || null,
      referenceId: referenceId || null,
      adminId: admin?.id || null,
      adminEmail: admin?.email || null,
    },
  });
  return { balanceBefore, balanceAfter };
}

async function approveDeposit(req, id) {
  const row = await prisma.deposit.findUnique({ where: { id } });
  if (!row) throw httpError(404, 'Request not found');
  if (row.status !== 'PENDING') throw httpError(409, 'This request was already processed');

  const history = [...asHistory(row.history), historyEntry('SUCCESS', req.admin)];
  await prisma.$transaction(async (tx) => {
    const updated = await tx.deposit.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: 'APPROVED',
        adminRemark: 'Approved',
        processedById: req.admin.id,
        processedByEmail: req.admin.email,
        processedAt: new Date(),
        reviewedAt: new Date(),
        history,
      },
    });
    if (!updated.count) throw httpError(409, 'This request was already processed');
    await creditWallet(tx, {
      userId: row.userId,
      amount: row.amount,
      source: 'DEPOSIT',
      remarks: 'Deposit approved',
      referenceId: row.referenceId,
      admin: req.admin,
    });
  });

  await awardReferral(row.userId, req.admin);
  await writeAudit(req, {
    action: 'DEPOSIT_APPROVED',
    entityType: 'deposit',
    entityId: id,
    targetType: 'transaction',
    targetId: unifiedId('deposit', id),
    summary: `Approved deposit of ${row.amount} USDT${row.network ? ` (${row.network})` : ''}`,
  });
  return { success: true, status: 'SUCCESS' };
}

async function rejectDeposit(req, id, { reason, note }) {
  const why = String(reason || '').trim().slice(0, 300);
  if (!why) throw httpError(400, 'Choose or enter a reason for rejecting');
  const row = await prisma.deposit.findUnique({ where: { id } });
  if (!row) throw httpError(404, 'Request not found');
  if (row.status !== 'PENDING') throw httpError(409, 'This request was already processed');
  const remark = [why, note].filter(Boolean).join(' — ').slice(0, 500);
  const history = [...asHistory(row.history), historyEntry('FAILED', req.admin, remark)];
  const updated = await prisma.deposit.updateMany({
    where: { id, status: 'PENDING' },
    data: {
      status: 'REJECTED',
      rejectionReason: why,
      adminRemark: remark,
      processedById: req.admin.id,
      processedByEmail: req.admin.email,
      processedAt: new Date(),
      reviewedAt: new Date(),
      history,
    },
  });
  if (!updated.count) throw httpError(409, 'This request was already processed');
  await writeAudit(req, {
    action: 'DEPOSIT_REJECTED',
    entityType: 'deposit',
    entityId: id,
    targetType: 'transaction',
    targetId: unifiedId('deposit', id),
    summary: `Rejected deposit of ${row.amount} USDT: ${remark}`,
  });
  return { success: true, status: 'FAILED' };
}

async function reverseDeposit(req, id, { reason, confirm }) {
  const why = String(reason || '').trim().slice(0, 300);
  if (!why) throw httpError(400, 'Give a reason for reversing this deposit');
  await assertStepUp(req, confirm);
  const row = await prisma.deposit.findUnique({ where: { id } });
  if (!row) throw httpError(404, 'Request not found');
  if (row.status !== 'APPROVED') throw httpError(409, 'Only an approved deposit can be reversed');
  const history = [...asHistory(row.history), historyEntry('REVERSED', req.admin, why)];
  await prisma.$transaction(async (tx) => {
    const updated = await tx.deposit.updateMany({
      where: { id, status: 'APPROVED' },
      data: {
        status: 'REVERSED',
        reversalReason: why,
        reversedAt: new Date(),
        reversedByEmail: req.admin.email,
        processedAt: new Date(),
        history,
      },
    });
    if (!updated.count) throw httpError(409, 'This deposit was already reversed');
    await debitWallet(tx, {
      userId: row.userId,
      amount: row.amount,
      source: 'DEPOSIT_REVERSAL',
      remarks: why,
      referenceId: row.referenceId,
      admin: req.admin,
    });
  });
  await writeAudit(req, {
    action: 'DEPOSIT_REVERSED',
    entityType: 'deposit',
    entityId: id,
    targetType: 'transaction',
    targetId: unifiedId('deposit', id),
    summary: `Reversed deposit of ${row.amount} USDT: ${why}`,
  });
  return { success: true, status: 'REVERSED' };
}

async function claimWithdrawal(req, kind, id) {
  const row = await loadRequest(kind, id);
  if (!row) throw httpError(404, 'Request not found');
  if (row.status !== 'PENDING') throw httpError(409, 'This request was already processed');
  const history = [...asHistory(row.history), historyEntry('PROCESSING', req.admin)];
  const updated = kind === 'sell'
    ? await prisma.sell.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'PROCESSING', claimedById: req.admin.id, claimedByEmail: req.admin.email, claimedAt: new Date(), history },
    })
    : await prisma.withdrawal.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'PROCESSING', claimedById: req.admin.id, claimedByEmail: req.admin.email, claimedAt: new Date(), history },
    });
  if (!updated.count) throw httpError(409, 'This request was already processed');
  await writeAudit(req, {
    action: kind === 'sell' ? 'SELL_CLAIMED' : 'WITHDRAWAL_CLAIMED',
    entityType: kind,
    entityId: id,
    targetType: 'transaction',
    targetId: unifiedId(kind, id),
    summary: kind === 'sell'
      ? `Started processing sell of ${row.amount} USDT${row.inrAmount != null ? ` (₹${row.inrAmount})` : ''}`
      : `Started processing withdrawal of ${row.amount} USDT to ${row.network || 'wallet'} (${row.walletAddress || 'no address'})`,
  });
  return { success: true, status: 'PROCESSING' };
}

async function releaseWithdrawal(req, kind, id) {
  const row = await loadRequest(kind, id);
  if (!row) throw httpError(404, 'Request not found');
  if (row.status !== 'PROCESSING') throw httpError(409, 'Only requests being processed can be released');
  const history = [...asHistory(row.history), historyEntry('PENDING', req.admin, 'Released back to the queue')];
  const updated = kind === 'sell'
    ? await prisma.sell.updateMany({
      where: { id, status: 'PROCESSING' },
      data: { status: 'PENDING', claimedById: null, claimedByEmail: null, claimedAt: null, history },
    })
    : await prisma.withdrawal.updateMany({
      where: { id, status: 'PROCESSING' },
      data: { status: 'PENDING', claimedById: null, claimedByEmail: null, claimedAt: null, history },
    });
  if (!updated.count) throw httpError(409, 'This request was already processed');
  await writeAudit(req, {
    action: kind === 'sell' ? 'SELL_RELEASED' : 'WITHDRAWAL_RELEASED',
    entityType: kind,
    entityId: id,
    targetType: 'transaction',
    targetId: unifiedId(kind, id),
    summary: `Released ${kind === 'sell' ? 'sell' : 'withdrawal'} of ${row.amount} USDT back to the queue`,
  });
  return { success: true, status: 'PENDING' };
}

async function payWithdrawal(req, kind, id, { utr, note }) {
  const row = await loadRequest(kind, id);
  if (!row) throw httpError(404, 'Request not found');
  if (!['PENDING', 'PROCESSING'].includes(row.status)) throw httpError(409, 'This request was already processed');
  const rule = payoutRefRule(row);
  const ref = rule.normalize(utr);
  const check = rule.validate(ref);
  if (!check.ok) throw httpError(400, check.error);

  const duplicate = await Promise.all([
    prisma.sell.findFirst({ where: { payoutRef: ref, ...(kind === 'sell' ? { id: { not: id } } : {}) } }),
    prisma.withdrawal.findFirst({ where: { payoutRef: ref, ...(kind === 'withdrawal' ? { id: { not: id } } : {}) } }),
  ]);
  if (duplicate.some(Boolean)) throw httpError(409, `This ${rule.field} was already used for another transaction`);

  const remark = [`${rule.field} ${ref}`, note].filter(Boolean).join(' — ').slice(0, 500);
  const history = [...asHistory(row.history), historyEntry('SUCCESS', req.admin, remark)];
  await prisma.$transaction(async (tx) => {
    const updated = kind === 'sell'
      ? await tx.sell.updateMany({
        where: { id, status: { in: ['PENDING', 'PROCESSING'] } },
        data: {
          status: 'APPROVED',
          payoutRef: ref,
          adminRemark: remark,
          processedById: req.admin.id,
          processedByEmail: req.admin.email,
          processedAt: new Date(),
          reviewedAt: new Date(),
          history,
        },
      })
      : await tx.withdrawal.updateMany({
        where: { id, status: { in: ['PENDING', 'PROCESSING'] } },
        data: {
          status: 'APPROVED',
          payoutRef: ref,
          adminRemark: remark,
          processedById: req.admin.id,
          processedByEmail: req.admin.email,
          processedAt: new Date(),
          reviewedAt: new Date(),
          history,
        },
      });
    if (!updated.count) throw httpError(409, 'This request was already processed');
    await debitWallet(tx, {
      userId: row.userId,
      amount: row.amount,
      source: kind === 'sell' ? 'SELL' : 'WITHDRAWAL',
      remarks: kind === 'sell' ? 'Sell request paid' : 'Withdrawal sent',
      referenceId: row.referenceId,
      admin: req.admin,
    });
  });
  await writeAudit(req, {
    action: kind === 'sell' ? 'SELL_PAID' : 'WITHDRAWAL_SENT',
    entityType: kind,
    entityId: id,
    targetType: 'transaction',
    targetId: unifiedId(kind, id),
    summary: kind === 'sell'
      ? `Paid ₹${Number(row.inrAmount || 0).toLocaleString('en-IN')} for ${row.amount} USDT · UTR ${ref}`
      : `Sent ${row.amount} USDT to ${row.network || 'wallet'} (${row.walletAddress || 'no address'}) · Txid ${ref}`,
  });
  return { success: true, status: 'SUCCESS' };
}

async function rejectWithdrawal(req, kind, id, { reason, note }) {
  const why = String(reason || '').trim().slice(0, 300);
  if (!why) throw httpError(400, 'Choose or enter a reason for rejecting');
  const row = await loadRequest(kind, id);
  if (!row) throw httpError(404, 'Request not found');
  if (!['PENDING', 'PROCESSING'].includes(row.status)) throw httpError(409, 'This request was already processed');
  const remark = [why, note].filter(Boolean).join(' — ').slice(0, 500);
  const history = [...asHistory(row.history), historyEntry('FAILED', req.admin, remark)];
  const data = {
    status: 'REJECTED',
    rejectionReason: why,
    adminRemark: remark,
    processedById: req.admin.id,
    processedByEmail: req.admin.email,
    processedAt: new Date(),
    reviewedAt: new Date(),
    history,
  };
  const updated = kind === 'sell'
    ? await prisma.sell.updateMany({ where: { id, status: { in: ['PENDING', 'PROCESSING'] } }, data })
    : await prisma.withdrawal.updateMany({ where: { id, status: { in: ['PENDING', 'PROCESSING'] } }, data });
  if (!updated.count) throw httpError(409, 'This request was already processed');
  await writeAudit(req, {
    action: kind === 'sell' ? 'SELL_REJECTED' : 'WITHDRAWAL_REJECTED',
    entityType: kind,
    entityId: id,
    targetType: 'transaction',
    targetId: unifiedId(kind, id),
    summary: `Rejected ${kind === 'sell' ? 'sell' : 'withdrawal'} of ${row.amount} USDT: ${remark}`,
  });
  return { success: true, status: 'FAILED' };
}

async function performAction(req, requestId, action, body) {
  const parsed = parseRequestId(requestId);
  if (!parsed) throw httpError(404, 'Request not found');
  const { kind, id } = parsed;

  if (kind === 'deposit') {
    if (action === 'approve') return approveDeposit(req, id);
    if (action === 'reject') return rejectDeposit(req, id, body);
    if (action === 'reverse') return reverseDeposit(req, id, body);
    throw httpError(400, `"${action}" is not available for this request`);
  }
  if (kind === 'sell' || kind === 'withdrawal') {
    if (action === 'claim') return claimWithdrawal(req, kind, id);
    if (action === 'release') return releaseWithdrawal(req, kind, id);
    if (action === 'pay') return payWithdrawal(req, kind, id, body);
    if (action === 'reject') return rejectWithdrawal(req, kind, id, body);
    throw httpError(400, `"${action}" is not available for this request`);
  }
  throw httpError(404, 'Request not found');
}

exports.getRequest = async (req, res) => {
  try {
    const parsed = parseRequestId(req.params.id);
    if (!parsed) return res.status(404).json({ error: 'Request not found' });
    const row = await loadRequest(parsed.kind, parsed.id);
    if (!row) return res.status(404).json({ error: 'Request not found' });
    const request = mapRequest(parsed.kind, row);
    const [wallet, depositStats, sellStats, withdrawalStats, openDeposits, openSells, openWithdrawals] = await Promise.all([
      walletSnapshot(row.userId),
      prisma.deposit.groupBy({ by: ['status'], where: { userId: row.userId }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.sell.groupBy({ by: ['status'], where: { userId: row.userId }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.withdrawal.groupBy({ by: ['status'], where: { userId: row.userId }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.deposit.count({ where: { userId: row.userId, status: 'PENDING' } }),
      prisma.sell.count({ where: { userId: row.userId, status: { in: ['PENDING', 'PROCESSING'] } } }),
      prisma.withdrawal.count({ where: { userId: row.userId, status: { in: ['PENDING', 'PROCESSING'] } } }),
    ]);

    const summary = {
      deposits: { approved: 0, rejected: 0, amount: 0 },
      withdrawals: { paid: 0, rejected: 0, amount: 0 },
    };
    for (const rowStat of depositStats) {
      if (rowStat.status === 'APPROVED') {
        summary.deposits.approved = rowStat._count._all;
        summary.deposits.amount = round6(rowStat._sum.amount || 0);
      } else if (rowStat.status === 'REJECTED') summary.deposits.rejected = rowStat._count._all;
    }
    for (const rowStat of [...sellStats, ...withdrawalStats]) {
      if (rowStat.status === 'APPROVED') {
        summary.withdrawals.paid += rowStat._count._all;
        summary.withdrawals.amount = round6(summary.withdrawals.amount + Number(rowStat._sum.amount || 0));
      } else if (rowStat.status === 'REJECTED') summary.withdrawals.rejected += rowStat._count._all;
    }

    const user = coinUser(row.user);
    const warnings = [];
    if (user?.status === 'SUSPENDED') warnings.push(`This user's account is suspended${user.suspension?.reason ? `: ${user.suspension.reason}` : ''}`);
    if (parsed.kind === 'deposit') {
      if (openDeposits > 1) warnings.push(`User has ${openDeposits - 1} other open deposit request${openDeposits > 2 ? 's' : ''}`);
      if (!row.txHash) warnings.push('No transaction hash (Txid) was submitted');
      else if (!txidCheck(row.txHash, row.network).ok) warnings.push(`Txid doesn't look like a valid ${row.network} transaction hash`);
    } else if (parsed.kind === 'sell') {
      if (openSells > 1) warnings.push(`User has ${openSells - 1} other open sell request${openSells > 2 ? 's' : ''}`);
      if (row.status === 'PENDING' && wallet.usdtAvailable < row.amount) warnings.push(`User's available balance (${wallet.usdtAvailable} USDT) is lower than this request`);
      if (!row.accountNo) warnings.push('No bank account on this request');
    } else {
      if (openWithdrawals > 1) warnings.push(`User has ${openWithdrawals - 1} other open withdrawal request${openWithdrawals > 2 ? 's' : ''}`);
      if (!row.walletAddress) warnings.push('No wallet address on this request');
      if (row.status === 'PENDING' && wallet.usdtAvailable < row.amount) warnings.push(`User's available balance (${wallet.usdtAvailable} USDT) is lower than this request`);
    }

    return res.json({
      agentCommission: null,
      request,
      user,
      wallet,
      summary,
      warnings,
      timeline: buildTimeline(request),
    });
  } catch (error) {
    console.error('Request detail error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.postRequestAction = async (req, res) => {
  try {
    const result = await performAction(req, req.params.id, String(req.body?.action || ''), req.body || {});
    return res.json(result);
  } catch (error) {
    return fail(res, error, 'Request action failed');
  }
};

exports.postBulkRequestAction = async (req, res) => {
  try {
    const { ids, action, reason, note } = req.body || {};
    const unique = [...new Set(Array.isArray(ids) ? ids.map(String) : [])].filter((id) => parseRequestId(id));
    if (!unique.length) return res.status(400).json({ error: 'Select at least one request' });
    if (unique.length > 100) return res.status(400).json({ error: 'Select at most 100 requests at a time' });
    if (action === 'reject' && !String(reason || '').trim()) {
      return res.status(400).json({ error: 'Choose or enter a reason for rejecting' });
    }
    const kinds = [...new Set(unique.map((id) => parseRequestId(id).kind))];
    if (kinds.length !== 1) return res.status(400).json({ error: `"${action}" can't be applied to this selection in bulk` });
    const kind = kinds[0];
    const allowed = kind === 'deposit' ? ['approve', 'reject'] : ['claim', 'reject'];
    if (!allowed.includes(action)) {
      return res.status(400).json({ error: `"${action}" can't be applied to this selection in bulk` });
    }

    const results = [];
    for (const id of unique) {
      try {
        await performAction(req, id, action, { reason, note });
        results.push({ id, ok: true });
      } catch (error) {
        results.push({ id, ok: false, error: error?.statusCode ? error.message : 'Server error' });
      }
    }
    const succeeded = results.filter((result) => result.ok).length;
    return res.json({ succeeded, failed: results.length - succeeded, results });
  } catch (error) {
    return fail(res, error, 'Bulk action failed');
  }
};

// ── Users ─────────────────────────────────────────────────────────────────
exports.getUsers = async (req, res) => {
  try {
    const params = parseListParams(req.query, { sortable: ['createdAt', 'fullName', 'balance'] });
    const where = {};
    if (params.q) where.OR = userSearchOr(params.q);
    if (params.dateRange) where.createdAt = params.dateRange;
    const status = String(req.query.status || '');
    if (status === 'suspended') where.status = 'SUSPENDED';
    if (status === 'active') where.status = { not: 'SUSPENDED' };
    if (String(req.query.balance || '') === 'positive') where.walletBalance = { gt: 0 };
    if (String(req.query.balance || '') === 'zero') where.walletBalance = { lte: 0 };
    const referred = String(req.query.referred || '');
    if (referred === 'yes') where.referredBy = { not: null };
    if (referred === 'no') where.referredBy = null;
    if (req.query.referrer) {
      const referrerId = Number(req.query.referrer);
      if (!Number.isFinite(referrerId)) return res.status(404).json({ error: 'Referrer not found' });
      const referrer = await prisma.user.findUnique({ where: { id: referrerId }, select: { referralCode: true } });
      if (!referrer) return res.status(404).json({ error: 'Referrer not found' });
      where.referredBy = referrer.referralCode;
    }
    if (String(req.query.pending || '') === '1') {
      const [depositUsers, sellUsers, withdrawalUsers] = await Promise.all([
        prisma.deposit.findMany({ where: { status: 'PENDING' }, distinct: ['userId'], select: { userId: true } }),
        prisma.sell.findMany({ where: { status: { in: ['PENDING', 'PROCESSING'] } }, distinct: ['userId'], select: { userId: true } }),
        prisma.withdrawal.findMany({ where: { status: { in: ['PENDING', 'PROCESSING'] } }, distinct: ['userId'], select: { userId: true } }),
      ]);
      where.id = { in: [...new Set([...depositUsers, ...sellUsers, ...withdrawalUsers].map((row) => row.userId))] };
    }

    const total = await prisma.user.count({ where });
    const orderBy = params.sortKey === 'balance'
      ? { walletBalance: params.sortDesc ? 'desc' : 'asc' }
      : { [params.sortKey]: params.sortDesc ? 'desc' : 'asc' };
    const users = await prisma.user.findMany({ where, orderBy, skip: params.skip, take: params.pageSize });
    const ids = users.map((user) => user.id);

    const [openDeposits, openSells, openWithdrawals, approvedDeposits, approvedSells, approvedWithdrawals] = ids.length
      ? await Promise.all([
        prisma.deposit.groupBy({ by: ['userId'], where: { userId: { in: ids }, status: 'PENDING' }, _count: { _all: true }, _sum: { amount: true } }),
        prisma.sell.groupBy({ by: ['userId'], where: { userId: { in: ids }, status: { in: ['PENDING', 'PROCESSING'] } }, _count: { _all: true }, _sum: { amount: true } }),
        prisma.withdrawal.groupBy({ by: ['userId'], where: { userId: { in: ids }, status: { in: ['PENDING', 'PROCESSING'] } }, _count: { _all: true }, _sum: { amount: true } }),
        prisma.deposit.groupBy({ by: ['userId'], where: { userId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
        prisma.sell.groupBy({ by: ['userId'], where: { userId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
        prisma.withdrawal.groupBy({ by: ['userId'], where: { userId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
      ])
      : [[], [], [], [], [], []];

    const sum = (rows) => new Map(rows.map((row) => [row.userId, Number(row._sum?.amount || 0)]));
    const count = (rows) => new Map(rows.map((row) => [row.userId, row._count._all]));
    const openDepositMap = count(openDeposits);
    const openSellMap = count(openSells);
    const openWithdrawalMap = count(openWithdrawals);
    const openAmountSell = sum(openSells);
    const openAmountWithdrawal = sum(openWithdrawals);
    const depositedMap = sum(approvedDeposits);
    const soldMap = sum(approvedSells);
    const withdrawnMap = sum(approvedWithdrawals);

    const rows = users.map((user) => {
      const openRequests = (openDepositMap.get(user.id) || 0) + (openSellMap.get(user.id) || 0) + (openWithdrawalMap.get(user.id) || 0);
      const locked = (openAmountSell.get(user.id) || 0) + (openAmountWithdrawal.get(user.id) || 0);
      return {
        ...coinUser(user),
        wallet: {
          usdtAvailable: Math.max(0, round6(Number(user.walletBalance || 0) - locked)),
          usdtDeposited: round6(depositedMap.get(user.id) || 0),
          usdtWithdrawn: round6((soldMap.get(user.id) || 0) + (withdrawnMap.get(user.id) || 0)),
        },
        openRequests,
      };
    });

    if (params.csv) {
      await writeAudit(req, { action: 'EXPORT_CSV', targetType: 'user', summary: `Exported ${rows.length} users` });
      return sendCsv(res, `users-${new Date().toISOString().slice(0, 10)}.csv`, [
        { label: 'User ID', value: (user) => user._id },
        { label: 'Name', value: (user) => user.fullName || '' },
        { label: 'Mobile', value: (user) => (user.mobile ? `+91 ${user.mobile}` : '') },
        { label: 'Email', value: (user) => user.email || '' },
        { label: 'Status', value: (user) => (user.status === 'SUSPENDED' ? 'Suspended' : 'Active') },
        { label: 'Suspension reason', value: (user) => user.suspension?.reason || '' },
        { label: 'Referral code', value: (user) => user.referralCode || '' },
        { label: 'Available (USDT)', value: (user) => user.wallet.usdtAvailable },
        { label: 'Deposited (USDT)', value: (user) => user.wallet.usdtDeposited },
        { label: 'Withdrawn (USDT)', value: (user) => user.wallet.usdtWithdrawn },
        { label: 'Open requests', value: (user) => user.openRequests },
        { label: 'Joined', value: (user) => user.createdAt },
      ], rows);
    }

    return res.json({ success: true, rows, total, page: params.page, pageSize: params.pageSize });
  } catch (error) {
    console.error('Users list error:', error);
    return res.status(500).json({ error: 'An unexpected server error occurred' });
  }
};

exports.getUser = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(404).json({ error: 'User not found' });
    const user = await prisma.user.findUnique({
      where: { id },
      include: { bankCards: { orderBy: { createdAt: 'desc' } } },
    });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const [wallet, payouts, referrer, referred, openDeposits, openSells, openWithdrawals, depositStats, sellStats, withdrawalStats, notes, lastDeposit, lastSell, lastWithdrawal, allSells] = await Promise.all([
      walletSnapshot(id),
      prisma.sell.groupBy({ by: ['accountNo'], where: { userId: id, status: 'APPROVED' }, _count: { _all: true }, _sum: { inrAmount: true }, _max: { processedAt: true } }),
      user.referredBy ? prisma.user.findUnique({ where: { referralCode: user.referredBy }, select: { id: true, fullName: true, phone: true, email: true, referralCode: true, status: true, createdAt: true } }) : null,
      user.referralCode ? prisma.user.count({ where: { referredBy: user.referralCode } }) : 0,
      prisma.deposit.aggregate({ where: { userId: id, status: 'PENDING' }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.sell.aggregate({ where: { userId: id, status: { in: ['PENDING', 'PROCESSING'] } }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.withdrawal.aggregate({ where: { userId: id, status: { in: ['PENDING', 'PROCESSING'] } }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.deposit.groupBy({ by: ['status'], where: { userId: id }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.sell.groupBy({ by: ['status'], where: { userId: id }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.withdrawal.groupBy({ by: ['status'], where: { userId: id }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.userNote.count({ where: { userId: id } }),
      prisma.deposit.findFirst({ where: { userId: id }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      prisma.sell.findFirst({ where: { userId: id }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      prisma.withdrawal.findFirst({ where: { userId: id }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      prisma.sell.findMany({ where: { userId: id, status: 'APPROVED' }, select: { inrAmount: true } }),
    ]);

    const payoutMap = new Map(payouts.map((row) => [row.accountNo, row]));
    const completedOf = (rows, status) => {
      const found = rows.find((row) => row.status === status);
      return {
        count: found?._count?._all || 0,
        amount: round6(found?._sum?.amount || 0),
        inr: 0,
      };
    };
    const sellInr = allSells.reduce((total, row) => total + Number(row.inrAmount || 0), 0);
    const lastActivityAt = [lastDeposit?.createdAt, lastSell?.createdAt, lastWithdrawal?.createdAt]
      .filter(Boolean)
      .sort((left, right) => left - right)
      .pop() || null;

    const userDetail = {
      ...coinUser(user),
      wallet,
      bankCards: user.bankCards.map((card) => {
        const paid = payoutMap.get(card.accountNo);
        return {
          ...card,
          _id: String(card.id),
          payouts: { count: paid?._count?._all || 0, inr: round6(paid?._sum?.inrAmount || 0), lastAt: paid?._max?.processedAt || null },
        };
      }),
      referrer: referrer ? coinUser(referrer) : null,
      agent: null,
      stats: {
        referred,
        openDeposits: { count: openDeposits._count._all, amount: round6(openDeposits._sum.amount || 0), inr: 0 },
        openSells: { count: openSells._count._all, amount: round6(openSells._sum.amount || 0), inr: 0 },
        openWithdrawals: { count: openWithdrawals._count._all, amount: round6(openWithdrawals._sum.amount || 0), inr: 0 },
        deposits: completedOf(depositStats, 'APPROVED'),
        sells: { ...completedOf(sellStats, 'APPROVED'), inr: round6(sellInr) },
        withdrawals: completedOf(withdrawalStats, 'APPROVED'),
        commission: { count: 0, amount: 0 },
        notes,
        lastActivityAt,
      },
    };

    return res.json({ user: userDetail });
  } catch (error) {
    console.error('User detail error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.updateUser = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    const body = req.body || {};
    const data = {};
    const changes = {};
    const change = (field, value) => {
      if ((user[field] ?? null) === (value ?? null)) return;
      changes[field] = { from: user[field] ?? null, to: value ?? null };
      data[field] = value;
    };
    if ('fullName' in body) change('fullName', String(body.fullName ?? '').trim().slice(0, 80) || null);
    if ('email' in body) {
      const email = String(body.email ?? '').trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email' });
      if (email && email !== (user.email || '')) {
        const exists = await prisma.user.findUnique({ where: { email } });
        if (exists && exists.id !== id) return res.status(409).json({ error: 'Another account already uses this email' });
      }
      change('email', email || null);
    }
    if ('mobile' in body) {
      const digits = String(body.mobile ?? '').replace(/\D/g, '').slice(-10);
      if (!/^[6-9]\d{9}$/.test(digits)) return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number' });
      if (digits !== user.phone) {
        const exists = await prisma.user.findUnique({ where: { phone: digits } });
        if (exists && exists.id !== id) return res.status(409).json({ error: 'Another account already uses this mobile number' });
        await assertStepUp(req, body.confirm);
        change('phone', digits);
        data.tokensValidFrom = new Date(Math.floor(Date.now() / 1000) * 1000);
      }
    }
    if (!Object.keys(changes).length) return res.json({ success: true, unchanged: true });
    await prisma.user.update({ where: { id }, data });
    await writeAudit(req, {
      action: 'USER_UPDATED',
      entityType: 'user',
      entityId: id,
      targetType: 'user',
      targetId: String(id),
      summary: `Changed ${Object.keys(changes).join(', ')} of ${user.phone ? `+91 ${user.phone}` : user.email || id}`,
      changes,
    });
    return res.json({ success: true });
  } catch (error) {
    return fail(res, error, 'Failed to update user');
  }
};

exports.deleteUser = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    const typed = String(req.body?.mobile ?? '').trim();
    const expected = user.phone || user.email || String(user.id);
    const matches = user.phone
      ? typed.replace(/\D/g, '').slice(-10) === user.phone
      : typed.toLowerCase() === String(expected).toLowerCase();
    if (!matches) {
      return res.status(400).json({
        error: user.phone ? 'The mobile number you typed does not match this account' : 'What you typed does not match this account',
      });
    }
    const [openDeposits, openSells, openWithdrawals] = await Promise.all([
      prisma.deposit.count({ where: { userId: id, status: 'PENDING' } }),
      prisma.sell.count({ where: { userId: id, status: { in: ['PENDING', 'PROCESSING'] } } }),
      prisma.withdrawal.count({ where: { userId: id, status: { in: ['PENDING', 'PROCESSING'] } } }),
    ]);
    const open = openDeposits + openSells + openWithdrawals;
    if (open) {
      return res.status(409).json({ error: `This user has ${open} request${open > 1 ? 's' : ''} still open. Approve or reject ${open > 1 ? 'them' : 'it'} first.` });
    }
    await assertStepUp(req, req.body?.confirm);
    const balanceAtDeletion = round6(user.walletBalance);

    const deleted = await prisma.$transaction(async (tx) => {
      const [deposits, sells, withdrawals, ledger, referrals, bankCards, cryptoWallets, notes, otps] = await Promise.all([
        tx.deposit.deleteMany({ where: { userId: id } }),
        tx.sell.deleteMany({ where: { userId: id } }),
        tx.withdrawal.deleteMany({ where: { userId: id } }),
        tx.walletHistory.deleteMany({ where: { userId: id } }),
        tx.referral.deleteMany({ where: { OR: [{ referrerId: id }, { referredUserId: id }] } }),
        tx.bankCard.deleteMany({ where: { userId: id } }),
        tx.cryptoWallet.deleteMany({ where: { userId: id } }),
        tx.userNote.deleteMany({ where: { userId: id } }),
        tx.otp.deleteMany({ where: { phone: user.phone } }),
      ]);
      const detached = user.referralCode
        ? await tx.user.updateMany({ where: { referredBy: user.referralCode }, data: { referredBy: null } })
        : { count: 0 };
      await tx.user.delete({ where: { id } });
      return {
        transactions: deposits.count + sells.count + withdrawals.count,
        ledgerEntries: ledger.count,
        referrals: referrals.count,
        bankCards: bankCards.count,
        cryptoWallets: cryptoWallets.count,
        notes: notes.count,
        otps: otps.count,
        referredUsersDetached: detached.count,
      };
    });

    await writeAudit(req, {
      action: 'USER_DELETED',
      entityType: 'user',
      entityId: id,
      targetType: 'user',
      targetId: String(id),
      summary: `Deleted ${user.fullName || 'user'} ${user.phone ? `+91 ${user.phone}` : user.email || id} — balance ${balanceAtDeletion} USDT, ${deleted.transactions} transactions`,
      changes: {
        account: { from: { fullName: user.fullName, mobile: user.phone, email: user.email, referralCode: user.referralCode, joined: user.createdAt }, to: null },
        balanceAtDeletion: { from: balanceAtDeletion, to: null },
        deleted: { from: null, to: deleted },
      },
    });
    return res.json({ success: true, deleted, kept: { referralsEarnedByOthers: 0, ledgerEntriesOfOthers: 0, agentCommissions: 0 }, balanceAtDeletion });
  } catch (error) {
    return fail(res, error, 'Failed to delete user');
  }
};

function suspensionPayload(user) {
  if (!user?.suspensionReason && !user?.suspendedAt) return null;
  return {
    reason: user.suspensionReason || '',
    at: user.suspendedAt,
    by: user.suspendedBy ? { email: user.suspendedBy } : null,
  };
}

exports.updateUserStatus = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = String(req.body?.status || '').toUpperCase();
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (!['ACTIVE', 'SUSPENDED'].includes(status)) return res.status(400).json({ error: 'Unknown status' });
    if (status === 'SUSPENDED' && !reason) return res.status(400).json({ error: 'Give a reason for suspending this account' });
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    if ((user.status || 'ACTIVE') === status) {
      return res.status(409).json({ error: status === 'SUSPENDED' ? 'This account is already suspended' : 'This account is already active' });
    }
    const updated = await prisma.user.update({
      where: { id },
      data: status === 'SUSPENDED'
        ? {
          status,
          suspensionReason: reason,
          suspendedAt: new Date(),
          suspendedBy: req.admin.email,
          tokensValidFrom: new Date(),
        }
        : {
          status: 'ACTIVE',
          suspensionReason: null,
          suspendedAt: null,
          suspendedBy: null,
        },
    });
    await writeAudit(req, {
      action: status === 'SUSPENDED' ? 'USER_SUSPENDED' : 'USER_REACTIVATED',
      entityType: 'user',
      entityId: id,
      targetType: 'user',
      targetId: String(id),
      summary: `${status === 'SUSPENDED' ? 'Suspended' : 'Reactivated'} ${user.phone ? `+91 ${user.phone}` : user.email || id}${reason ? `: ${reason}` : ''}`,
      changes: { status: { from: user.status || 'ACTIVE', to: status } },
    });
    return res.json({ success: true, status: updated.status, suspension: suspensionPayload(updated) });
  } catch (error) {
    return fail(res, error, 'Failed to change user status');
  }
};

exports.getUserNotes = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(404).json({ error: 'User not found' });
    const notes = await prisma.userNote.findMany({ where: { userId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 });
    return res.json({
      notes: notes.map((note) => ({
        _id: String(note.id),
        id: note.id,
        text: note.text,
        author: { id: note.adminId, email: note.adminEmail, role: 'admin' },
        createdAt: note.createdAt,
      })),
    });
  } catch (error) {
    console.error('Notes list error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.addUserNote = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const text = String(req.body?.text ?? '').trim();
    if (!text) return res.status(400).json({ error: 'Write a note first' });
    if (text.length > 2000) return res.status(400).json({ error: 'Notes can be at most 2000 characters' });
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    const note = await prisma.userNote.create({ data: { userId: id, text, adminId: req.admin.id, adminEmail: req.admin.email } });
    await writeAudit(req, {
      action: 'USER_NOTE_ADDED',
      entityType: 'user',
      entityId: id,
      targetType: 'user',
      targetId: String(id),
      summary: `Added a note: "${text.length > 80 ? `${text.slice(0, 80)}…` : text}"`,
    });
    return res.status(201).json({
      note: {
        _id: String(note.id),
        id: note.id,
        text: note.text,
        author: { id: note.adminId, email: note.adminEmail, role: 'admin' },
        createdAt: note.createdAt,
      },
    });
  } catch (error) {
    console.error('Add note error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.deleteUserNote = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const noteId = Number(req.query.noteId);
    if (!Number.isFinite(noteId)) return res.status(404).json({ error: 'Note not found' });
    const note = await prisma.userNote.findFirst({ where: { id: noteId, userId: id } });
    if (!note) return res.status(404).json({ error: 'Note not found' });
    await prisma.userNote.delete({ where: { id: noteId } });
    await writeAudit(req, {
      action: 'USER_NOTE_DELETED',
      entityType: 'user',
      entityId: id,
      targetType: 'user',
      targetId: String(id),
      summary: `Deleted a note by ${note.adminEmail || 'unknown'}: "${note.text.length > 80 ? `${note.text.slice(0, 80)}…` : note.text}"`,
    });
    return res.json({ success: true });
  } catch (error) {
    console.error('Delete note error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.getUserLedger = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(req.query.pageSize, 10) || 20));
    const [user, total, entries] = await Promise.all([
      prisma.user.findUnique({ where: { id }, select: { walletBalance: true } }),
      prisma.walletHistory.count({ where: { userId: id } }),
      prisma.walletHistory.findMany({
        where: { userId: id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
      }),
    ]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const referenceIds = [...new Set(entries.map((entry) => entry.referenceId).filter(Boolean))];
    const [deposits, sells, withdrawals] = referenceIds.length
      ? await Promise.all([
        prisma.deposit.findMany({ where: { userId: id, referenceId: { in: referenceIds } }, select: { id: true, referenceId: true } }),
        prisma.sell.findMany({ where: { userId: id, referenceId: { in: referenceIds } }, select: { id: true, referenceId: true } }),
        prisma.withdrawal.findMany({ where: { userId: id, referenceId: { in: referenceIds } }, select: { id: true, referenceId: true, network: true } }),
      ])
      : [[], [], []];
    const refMap = new Map();
    for (const row of deposits) {
      refMap.set(row.referenceId, { _id: unifiedId('deposit', row.id), type: 'DEPOSIT', kind: 'DEPOSIT', depositId: row.referenceId });
    }
    for (const row of sells) {
      refMap.set(row.referenceId, { _id: unifiedId('sell', row.id), type: 'SELL', kind: 'SELL', network: 'BANK', depositId: row.referenceId });
    }
    for (const row of withdrawals) {
      refMap.set(row.referenceId, { _id: unifiedId('withdrawal', row.id), type: 'SELL', kind: 'WITHDRAW', network: row.network, depositId: row.referenceId });
    }

    const rows = entries.slice(0, pageSize).map((entry, index) => {
      const signed = entry.type === 'DEBIT' ? -Math.abs(Number(entry.amount || 0)) : Math.abs(Number(entry.amount || 0));
      const older = entries[index + 1];
      const gap = older ? Number(entry.balanceAfter) - signed - Number(older.balanceAfter) : 0;
      return {
        _id: String(entry.id),
        id: entry.id,
        userId: String(entry.userId),
        kind: entry.kind || entry.source || 'ADJUSTMENT',
        amount: round6(signed),
        balanceAfter: round6(entry.balanceAfter),
        transactionId: entry.referenceId ? refMap.get(entry.referenceId) || null : null,
        fromUserId: null,
        category: entry.category || null,
        note: entry.note || entry.remarks || null,
        actor: entry.adminId || entry.adminEmail
          ? { id: entry.adminId, email: entry.adminEmail, role: entry.actorRole || 'admin' }
          : (entry.actorId || entry.actorEmail ? { id: entry.actorId, email: entry.actorEmail, role: entry.actorRole || 'admin' } : null),
        createdAt: entry.createdAt,
        gapBefore: Math.abs(gap) > 1e-6 ? round6(gap) : 0,
      };
    });
    const currentBalance = round6(user.walletBalance);
    const lastPage = (page - 1) * pageSize + rows.length >= total;
    const oldest = lastPage ? rows[rows.length - 1] : null;
    return res.json({
      rows,
      total,
      page,
      pageSize,
      currentBalance,
      openingBalance: oldest ? round6(Number(oldest.balanceAfter) - Number(oldest.amount)) : null,
      unrecorded: page === 1 ? round6(currentBalance - Number(rows[0]?.balanceAfter || currentBalance)) : 0,
    });
  } catch (error) {
    console.error('Ledger error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.getUserActivity = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(req.query.pageSize, 10) || 20));
    const [deposits, sells, withdrawals] = await Promise.all([
      prisma.deposit.findMany({ where: { userId: id }, select: { id: true }, take: 500 }),
      prisma.sell.findMany({ where: { userId: id }, select: { id: true }, take: 500 }),
      prisma.withdrawal.findMany({ where: { userId: id }, select: { id: true }, take: 500 }),
    ]);
    const transactionTargets = [
      ...deposits.map((row) => unifiedId('deposit', row.id)),
      ...sells.map((row) => unifiedId('sell', row.id)),
      ...withdrawals.map((row) => unifiedId('withdrawal', row.id)),
    ];
    const targetIds = transactionTargets.length ? transactionTargets : ['__none__'];
    const where = {
      OR: [
        { targetType: 'user', targetId: String(id) },
        { entityType: 'user', entityId: id },
        { targetType: 'transaction', targetId: { in: targetIds } },
      ],
    };
    const [logs, total] = await Promise.all([
      prisma.adminAuditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.adminAuditLog.count({ where }),
    ]);
    return res.json({ rows: logs.map(mapAuditLog), total, page, pageSize });
  } catch (error) {
    console.error('User activity error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.adjustUserWallet = async (req, res) => {
  try {
    const userId = Number(req.body?.userId);
    const type = String(req.body?.type || '').toUpperCase();
    const amount = Math.round(Number(req.body?.amount) * 1e6) / 1e6;
    const category = String(req.body?.category || '');
    const note = String(req.body?.note ?? '').trim().slice(0, 300);
    const reasons = {
      BONUS: { label: 'Bonus or promotion', user: 'Bonus' },
      MISSED_DEPOSIT: { label: 'Deposit that was not credited', user: 'Deposit credit' },
      REFUND: { label: 'Refund', user: 'Refund' },
      CORRECTION: { label: 'Correcting a mistake', user: 'Balance correction' },
      REVERSAL: { label: 'Reversing a wrong credit', user: 'Balance correction' },
      OTHER: { label: 'Other (explain in the note)', user: 'Balance adjustment' },
    };
    const reason = reasons[category];
    if (!Number.isFinite(userId) || !['CREDIT', 'DEBIT'].includes(type)) return res.status(400).json({ error: 'Missing required fields' });
    if (!reason) return res.status(400).json({ error: 'Choose a reason for the adjustment' });
    if (category === 'OTHER' && !note) return res.status(400).json({ error: 'Explain the adjustment in the note' });
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });
    if (amount > 1e7) return res.status(400).json({ error: 'Amount is too large for a single adjustment' });
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { phone: true, email: true } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const result = await prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({ where: { id: userId }, select: { walletBalance: true } });
      const balanceBefore = Number(before.walletBalance || 0);
      if (type === 'DEBIT' && balanceBefore < amount) throw httpError(400, "Debit exceeds the user's available balance");
      const balanceAfter = type === 'CREDIT' ? balanceBefore + amount : balanceBefore - amount;
      await tx.user.update({ where: { id: userId }, data: { walletBalance: balanceAfter } });
      await tx.walletHistory.create({
        data: {
          userId,
          type,
          source: 'ADJUSTMENT',
          kind: 'ADJUSTMENT',
          category,
          note: note || null,
          amount,
          balanceBefore,
          balanceAfter,
          remarks: reason.user,
          adminId: req.admin.id,
          adminEmail: req.admin.email,
        },
      });
      return { balanceAfter, balanceBefore };
    });
    await writeAudit(req, {
      action: 'WALLET_ADJUSTED',
      entityType: 'user',
      entityId: userId,
      targetType: 'user',
      targetId: String(userId),
      summary: `${type === 'CREDIT' ? 'Credited' : 'Debited'} ${amount} USDT · ${reason.label}${note ? `: ${note}` : ''} (user ${user.phone ? `+91 ${user.phone}` : user.email || userId})`,
      changes: { usdtAvailable: { from: round6(result.balanceBefore), to: round6(result.balanceAfter) } },
    });
    return res.json({ success: true, newBalance: round6(result.balanceAfter) });
  } catch (error) {
    return fail(res, error, 'Internal Server Error');
  }
};

exports.deleteBankCard = async (req, res) => {
  try {
    const userId = Number(req.params.id);
    const cardId = Number(req.params.cardId);
    const reason = String(req.body?.reason ?? '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ error: 'Give a reason for removing this bank account' });
    const card = await prisma.bankCard.findFirst({ where: { id: cardId, userId } });
    if (!card) return res.status(404).json({ error: 'Bank account not found' });
    await prisma.bankCard.delete({ where: { id: cardId } });
    if (card.isSelected) {
      const next = await prisma.bankCard.findFirst({ where: { userId }, orderBy: { createdAt: 'desc' } });
      if (next) await prisma.bankCard.update({ where: { id: next.id }, data: { isSelected: true } });
    }
    await writeAudit(req, {
      action: 'USER_BANK_REMOVED',
      entityType: 'user',
      entityId: userId,
      targetType: 'user',
      targetId: String(userId),
      summary: `Removed ${card.bankName || 'bank'} account ending ${String(card.accountNo).slice(-4)} (${card.payeeName}): ${reason}`,
    });
    return res.json({ success: true });
  } catch (error) {
    console.error('Delete bank card error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

// ── Settings ──────────────────────────────────────────────────────────────
exports.getSettings = async (req, res) => {
  try {
    const settings = await loadSettings();
    const admin = await prisma.adminUser.findUnique({ where: { id: req.admin.id }, select: { totpEnabled: true } });
    settings.walletIntegrity = verifyWalletIntegrity(settings);
    settings.adminTwoFactorEnabled = Boolean(admin?.totpEnabled);
    return res.json({ settings });
  } catch (error) {
    console.error('Settings get error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

exports.updateSettings = async (req, res) => {
  try {
    const body = req.body || {};
    const patch = cleanSettingsPatch(body);
    const reSignRequested = Boolean(body.reSignWallet);
    if (!Object.keys(patch).length && !reSignRequested) return res.status(400).json({ error: 'Nothing to save' });

    const current = await loadSettings();
    checkWallets(patch, current);
    const targetMin = 'withdrawMin' in patch ? patch.withdrawMin : current.withdrawMin;
    const targetMax = 'withdrawMax' in patch ? patch.withdrawMax : current.withdrawMax;
    if (targetMax > 0 && targetMin > 0 && targetMax < targetMin) {
      return res.status(400).json({ error: 'Maximum withdrawal cannot be less than Minimum withdrawal' });
    }

    const walletModified = isWalletModified(current, patch) || reSignRequested;
    const risky = diffSettings(current, patch, RISKY_SETTINGS.filter((field) => field in patch));
    const admin = await prisma.adminUser.findUnique({ where: { id: req.admin.id } });

    if (walletModified) {
      if (!admin?.totpEnabled) {
        return res.status(403).json({
          error: 'Security Requirement: You must enable Two-Factor Authentication (Authenticator App) in Settings > Security before you can update or seal crypto wallet addresses.',
          requiresTwoFactorSetup: true,
        });
      }
      const changes = Object.keys(risky).length ? risky : { walletSeal: { from: 'Current seal', to: 'New Authenticator App seal' } };
      if (!body.confirm) {
        return res.status(403).json({ needsConfirmation: true, changes, twoFactor: true, walletChange: true });
      }
      let check;
      try {
        check = await verifyStepUp(req.admin.id, body.confirm, req);
      } catch (error) {
        check = { ok: false, status: 500, error: error.message };
      }
      if (!check.ok) {
        return res.status(check.status || 401).json({
          error: check.error,
          needsConfirmation: true,
          changes,
          twoFactor: true,
          walletChange: true,
        });
      }
      const merged = {
        trc20Address: 'trc20Address' in patch ? patch.trc20Address : current.trc20Address,
        erc20Address: 'erc20Address' in patch ? patch.erc20Address : current.erc20Address,
        trc20QrUrl: 'trc20QrUrl' in patch ? patch.trc20QrUrl : current.trc20QrUrl,
        erc20QrUrl: 'erc20QrUrl' in patch ? patch.erc20QrUrl : current.erc20QrUrl,
      };
      patch.walletSeal = generateWalletSeal({
        ...merged,
        adminId: admin.id,
        adminEmail: admin.email,
        totpStep: check.totpStep || 0,
        signedAt: new Date(),
      });
    } else if (Object.keys(risky).length) {
      const changes = risky;
      const twoFactor = Boolean(admin?.totpEnabled);
      if (!body.confirm) return res.status(403).json({ needsConfirmation: true, changes, twoFactor });
      const check = await verifyStepUp(req.admin.id, body.confirm, req);
      if (!check.ok) {
        return res.status(check.status || 401).json({ error: check.error, needsConfirmation: true, changes, twoFactor });
      }
    }

    await persistSettings(patch);
    const saved = await loadSettings();
    const changes = diffSettings(current, saved, Object.keys(patch));
    if (Object.keys(changes).length) {
      await writeAudit(req, {
        action: 'SETTINGS_UPDATED',
        entityType: 'settings',
        targetType: 'settings',
        summary: `Changed ${Object.keys(changes).join(', ')}`,
        changes,
      });
    }
    saved.walletIntegrity = verifyWalletIntegrity(saved);
    saved.adminTwoFactorEnabled = Boolean(admin?.totpEnabled);
    return res.json({ settings: saved });
  } catch (error) {
    if (error.statusCode === 400) return res.status(400).json({ error: error.message });
    console.error('Settings update error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

// ── Audit log ─────────────────────────────────────────────────────────────
const AUDIT_LABELS = {
  DEPOSIT_APPROVED: 'Deposit approved', DEPOSIT_REJECTED: 'Deposit rejected', DEPOSIT_REVERSED: 'Deposit reversed',
  SELL_CLAIMED: 'Sell claimed', SELL_RELEASED: 'Sell released', SELL_PAID: 'Sell paid', SELL_REJECTED: 'Sell rejected',
  WITHDRAWAL_CLAIMED: 'Withdrawal claimed', WITHDRAWAL_RELEASED: 'Withdrawal released',
  WITHDRAWAL_SENT: 'Withdrawal sent', WITHDRAWAL_PAID: 'Withdrawal paid', WITHDRAWAL_REJECTED: 'Withdrawal rejected',
  WALLET_ADJUSTED: 'Wallet adjusted', SETTINGS_UPDATED: 'Settings updated',
  PASSWORD_CHANGED: 'Password changed', EMAIL_CHANGED: 'Email changed',
  ADMIN_LOGIN: 'Signed in', ADMIN_LOGIN_FAILED: 'Failed sign-in', ADMIN_LOCKED: 'Account locked',
  EXPORT_CSV: 'Data exported', USER_SUSPENDED: 'User suspended', USER_REACTIVATED: 'User reactivated',
  USER_NOTE_ADDED: 'Note added', USER_NOTE_DELETED: 'Note deleted',
  SESSIONS_REVOKED: 'Sessions signed out', TWO_FACTOR_ENABLED: 'Two-factor turned on',
  TWO_FACTOR_DISABLED: 'Two-factor turned off', RECOVERY_CODES_RENEWED: 'Recovery codes renewed',
  USER_UPDATED: 'User details changed', USER_DELETED: 'User deleted', USER_BANK_REMOVED: 'Bank account removed',
};

function mapAuditLog(row) {
  return {
    _id: String(row.id),
    id: row.id,
    actorId: row.adminId ? String(row.adminId) : null,
    actorEmail: row.adminEmail || '',
    actorRole: row.actorRole || 'admin',
    action: row.action,
    targetType: row.targetType || row.entityType || null,
    targetId: row.targetId || (row.entityId != null ? String(row.entityId) : null),
    summary: row.summary || row.details || '',
    changes: row.changes || undefined,
    ip: row.ipAddress || null,
    createdAt: row.createdAt,
  };
}

exports.getAuditLogs = async (req, res) => {
  try {
    const params = parseListParams(req.query, { maxPageSize: 100 });
    const where = {};
    const role = String(req.query.role || '');
    if (['admin', 'agent', 'moderator'].includes(role)) where.actorRole = role;
    if (req.query.action) where.action = String(req.query.action);
    if (params.dateRange) where.createdAt = params.dateRange;
    if (params.q) {
      where.OR = [
        { adminEmail: { contains: params.q, mode: 'insensitive' } },
        { summary: { contains: params.q, mode: 'insensitive' } },
        { details: { contains: params.q, mode: 'insensitive' } },
        { targetId: { contains: params.q, mode: 'insensitive' } },
        { ipAddress: { contains: params.q, mode: 'insensitive' } },
      ];
    }
    const [rows, total] = await Promise.all([
      prisma.adminAuditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: params.skip, take: params.pageSize }),
      prisma.adminAuditLog.count({ where }),
    ]);
    if (params.csv) {
      await writeAudit(req, { action: 'EXPORT_CSV', targetType: 'audit', summary: `Exported ${rows.length} audit log entries` });
      return sendCsv(res, `audit-log-${new Date().toISOString().slice(0, 10)}.csv`, [
        { label: 'Time', value: (row) => row.createdAt },
        { label: 'Actor', value: (row) => row.adminEmail },
        { label: 'Role', value: (row) => row.actorRole || 'admin' },
        { label: 'Action', value: (row) => AUDIT_LABELS[row.action] || row.action },
        { label: 'Target', value: (row) => (row.targetType || row.entityType ? `${row.targetType || row.entityType} ${row.targetId || row.entityId || ''}`.trim() : '') },
        { label: 'Details', value: (row) => row.summary || row.details || '' },
        { label: 'Changes', value: (row) => (row.changes ? JSON.stringify(row.changes) : '') },
        { label: 'IP', value: (row) => row.ipAddress || '' },
      ], rows);
    }
    return res.json({ rows: rows.map(mapAuditLog), total, page: params.page, pageSize: params.pageSize });
  } catch (error) {
    console.error('Audit list error:', error);
    return res.status(500).json({ error: 'Server error' });
  }
};

// ── Search & market price ─────────────────────────────────────────────────
exports.search = async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q.length < 2) return res.json({ users: [], agents: [], transactions: [] });
    const users = await prisma.user.findMany({
      where: {
        OR: [
          ...userSearchOr(q),
          ...(/^\d+$/.test(q) ? [{ id: Number(q) }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 6,
    });
    const parsed = parseRequestId(q);
    const transactionWhere = {
      OR: [
        { referenceId: { contains: q, mode: 'insensitive' } },
        { txHash: { contains: q, mode: 'insensitive' } },
        ...(/^\d+$/.test(q) ? [{ id: Number(q) }] : []),
        ...(parsed && parsed.kind === 'deposit' ? [{ id: parsed.id }] : []),
      ],
    };
    const sellWhere = {
      OR: [
        { referenceId: { contains: q, mode: 'insensitive' } },
        { payoutRef: { contains: q, mode: 'insensitive' } },
        { accountNo: { contains: q, mode: 'insensitive' } },
        ...(/^\d+$/.test(q) ? [{ id: Number(q) }] : []),
        ...(parsed && parsed.kind === 'sell' ? [{ id: parsed.id }] : []),
      ],
    };
    const withdrawalWhere = {
      OR: [
        { referenceId: { contains: q, mode: 'insensitive' } },
        { payoutRef: { contains: q, mode: 'insensitive' } },
        { walletAddress: { contains: q, mode: 'insensitive' } },
        ...(/^\d+$/.test(q) ? [{ id: Number(q) }] : []),
        ...(parsed && parsed.kind === 'withdrawal' ? [{ id: parsed.id }] : []),
      ],
    };
    const [deposits, sells, withdrawals] = await Promise.all([
      prisma.deposit.findMany({ where: transactionWhere, orderBy: { createdAt: 'desc' }, take: 6, include: { user: true } }),
      prisma.sell.findMany({ where: sellWhere, orderBy: { createdAt: 'desc' }, take: 6, include: { user: true } }),
      prisma.withdrawal.findMany({ where: withdrawalWhere, orderBy: { createdAt: 'desc' }, take: 6, include: { user: true } }),
    ]);
    return res.json({
      users: users.map(coinUser),
      agents: [],
      transactions: [...deposits.map(mapDeposit), ...sells.map(mapSell), ...withdrawals.map(mapWithdrawal)]
        .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
        .slice(0, 6),
    });
  } catch (error) {
    console.error('Search error:', error);
    return res.status(500).json({ error: 'Search failed' });
  }
};

const marketCache = { at: 0, price: null };
exports.getMarketPrice = async (req, res) => {
  if (Date.now() - marketCache.at > 60 * 1000) {
    const url = process.env.MARKET_PRICE_URL || 'https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=inr';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      const value = response.ok ? (await response.json())?.tether?.inr : null;
      marketCache.price = typeof value === 'number' && value > 0 ? value : null;
    } catch {
      marketCache.price = null;
    } finally {
      clearTimeout(timer);
    }
    marketCache.at = Date.now();
  }
  return res.json({ price: marketCache.price, source: 'CoinGecko', at: new Date(marketCache.at) });
};
