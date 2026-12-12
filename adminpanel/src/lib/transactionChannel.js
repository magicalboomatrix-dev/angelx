// Selling USDT for INR and withdrawing USDT back out to a crypto wallet are different
// products, but both are stored as Transaction type "SELL" (the admin queue, analytics and
// permissions are all built on that type, so it stays as it is). What separates them is the
// destination: a bank sell carries network "BANK" and real bankDetails, while a crypto
// withdrawal carries the chain, "TRC20" or "ERC20", and a wallet address.
//
// This is the single place that knows that rule, so the history screens can show one kind
// each: sells in Exchange history, withdrawals in Withdraw history.

const BANK_NETWORK = 'BANK';

// True when this transaction pays out to a crypto wallet rather than to a bank account
export function isCryptoPayout(tx) {
  const network = tx?.network ? String(tx.network).toUpperCase() : null;
  return Boolean(network) && network !== BANK_NETWORK;
}

// What the user sees it as, regardless of how it is stored
export function kindOf(tx) {
  if (tx?.type !== 'SELL') return tx?.type || null;
  return isCryptoPayout(tx) ? 'WITHDRAW' : 'SELL';
}

// ── Admin queues ────────────────────────────────────────────────────────
// Three queues over two stored types. SELL and WITHDRAW are both type "SELL" in the
// database (changing that would hide every open request from the admin queue), separated
// by where the money goes.

// The channel a queue works on, as sent by the admin pages (?channel=)
export const CHANNEL = { BANK: 'BANK', CRYPTO: 'CRYPTO' };

// Transaction hash formats, used to record what was actually sent on-chain
const TXID_PATTERNS = { TRC20: /^[0-9a-fA-F]{64}$/, ERC20: /^0x[0-9a-fA-F]{64}$/ };
const REPEATING_HEX = /^([0-9a-f]{1,8})\1+$/i;

function normalizeTxid(raw) {
  return String(raw || '').replace(/\s/g, '').toLowerCase();
}

function hasRealisticHexEntropy(hex) {
  const uniqueChars = new Set(hex.toLowerCase()).size;
  return uniqueChars >= 6 && !REPEATING_HEX.test(hex);
}

// Strict validator for user deposits and crypto payouts: rejects empty values, wrong-network
// hashes, and obvious placeholder/repeated-pattern strings.
function validateTxid(raw, network) {
  const txid = normalizeTxid(raw);
  const net = String(network || '').toUpperCase();
  if (!txid) {
    return { ok: false, txid, error: 'Please enter the transaction hash (Txid).' };
  }
  const pattern = TXID_PATTERNS[net];
  if (!pattern) {
    return { ok: false, txid, error: `Unsupported network "${network || 'none'}".` };
  }
  const hexBody = net === 'ERC20' ? txid.slice(2) : txid;
  if (!pattern.test(txid) || !hasRealisticHexEntropy(hexBody)) {
    return {
      ok: false,
      txid,
      error: net === 'TRC20'
        ? 'Enter a valid TRC20 transaction hash (64 hex characters, without 0x).'
        : 'Enter a valid ERC20 transaction hash (0x followed by 64 hex characters).',
    };
  }
  return { ok: true, txid, error: null };
}

function isValidAnyTxid(raw) {
  return validateTxid(raw, 'TRC20').ok || validateTxid(raw, 'ERC20').ok;
}

// What finishing a request has to be given: a bank UTR for a sell, the on-chain transaction
// hash for a withdrawal. A hash is 64+ characters, so it never fits the UTR pattern.
export function payoutRefRule(tx) {
  if (!isCryptoPayout(tx)) {
    return {
      field: 'UTR',
      label: 'Bank reference (UTR) of the transfer',
      pattern: /^[A-Z0-9]{6,30}$/,
      error: 'Enter the bank reference (UTR) of the transfer: 6-30 letters or digits',
      normalize: (v) => String(v || '').replace(/\s/g, '').toUpperCase(),
    };
  }
  const network = String(tx?.network || '').toUpperCase();
  const pattern = TXID_PATTERNS[network];
  return {
    field: 'TXID',
    label: `${network || 'Chain'} transaction hash`,
    pattern: pattern || /^(?:0x)?[0-9a-fA-F]{64}$/,
    error: pattern
      ? `Enter a valid ${network} transaction hash of the transfer`
      : 'Enter a valid TRC20 or ERC20 transaction hash of the transfer',
    normalize: normalizeTxid,
  };
}

export function validatePayoutRef(tx, raw) {
  const rule = payoutRefRule(tx);
  const ref = rule.normalize(raw);
  if (!isCryptoPayout(tx)) {
    const ok = rule.pattern.test(ref);
    return { ok, ref, field: rule.field, label: rule.label, error: ok ? null : rule.error };
  }
  const network = String(tx?.network || '').toUpperCase();
  const check = TXID_PATTERNS[network]
    ? validateTxid(ref, network)
    : isValidAnyTxid(ref)
      ? { ok: true, txid: ref, error: null }
      : { ok: false, txid: ref, error: rule.error };
  return {
    ok: check.ok,
    ref: check.txid,
    field: rule.field,
    label: rule.label,
    error: check.ok ? null : check.error,
  };
}
