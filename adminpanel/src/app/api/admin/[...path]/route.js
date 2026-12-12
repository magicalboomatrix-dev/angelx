import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const API_BASE = (process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/$/, '');
const COOKIE = 'adminToken';
const MAX_AGE = 7 * 24 * 60 * 60;

// The admin UI was written for same-origin API routes. This catch-all keeps those
// calls working while the actual admin API runs in the Express backend.
function cookieOptions() {
  const isProduction = process.env.NODE_ENV === 'production';
  // For cross-subdomain (admin.angelx.ind.in -> api.angelx.ind.in)
  // Use 'none' for cross-site, 'lax' for same-site
  const sameSite = isProduction ? 'none' : 'lax';
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite,
    path: '/',
    maxAge: MAX_AGE,
    domain: isProduction ? '.angelx.ind.in' : undefined,
  };
}

function readToken(request) {
  return request.cookies.get(COOKIE)?.value || null;
}

function upstreamHeaders(request, token) {
  const headers = new Headers();
  const contentType = request.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  const accept = request.headers.get('accept');
  if (accept) headers.set('accept', accept);
  const ip = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip');
  if (ip) headers.set('x-forwarded-for', ip);
  if (token) headers.set('authorization', `Bearer ${token}`);
  return headers;
}

async function bodyOf(request) {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  return request.arrayBuffer();
}

async function forward(request, path, token) {
  const url = new URL(request.url);
  const target = `${API_BASE}${path}${url.search}`;
  const res = await fetch(target, {
    method: request.method,
    headers: upstreamHeaders(request, token),
    body: await bodyOf(request),
    cache: 'no-store',
    redirect: 'manual',
  });

  const headers = new Headers();
  for (const name of ['content-type', 'content-disposition', 'cache-control']) {
    const value = res.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new NextResponse(await res.arrayBuffer(), { status: res.status, headers });
}

async function login(request) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const res = await fetch(`${API_BASE}/api/admin/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(request.headers.get('x-forwarded-for') ? { 'x-forwarded-for': request.headers.get('x-forwarded-for') } : {}),
    },
    body: JSON.stringify(payload),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    return NextResponse.json(data, { status: res.status });
  }

  // A correct password on a 2FA account answers without a session token.
  if (!data.token) {
    return NextResponse.json(data, { status: res.status });
  }

  const response = NextResponse.json({
    message: 'Login successful',
    admin: data.admin || null,
    email: data.admin?.email,
    role: data.admin?.role || 'admin',
  });
  response.cookies.set(COOKIE, data.token, cookieOptions());
  return response;
}

async function checkSession(request) {
  const token = readToken(request);
  if (!token) return NextResponse.json({ valid: false }, { status: 401 });

  const res = await fetch(`${API_BASE}/api/admin/auth/me`, {
    headers: { authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.admin) {
    const response = NextResponse.json({ valid: false }, { status: 401 });
    response.cookies.set(COOKIE, '', { ...cookieOptions(), maxAge: 0 });
    return response;
  }
  return NextResponse.json({
    valid: true,
    email: data.admin.email,
    role: data.admin.role,
    isAdmin: data.admin.role === 'admin',
  });
}

async function logout(request) {
  const token = readToken(request);
  try {
    await fetch(`${API_BASE}/api/admin/auth/logout`, {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
      cache: 'no-store',
    });
  } catch {
    // Clearing the cookie is what matters; the backend session expires on its own.
  }
  const response = NextResponse.json({ message: 'Logged out' });
  response.cookies.set(COOKIE, '', { ...cookieOptions(), maxAge: 0 });
  return response;
}

export async function GET(request, context) {
  const { path = [] } = await context.params;
  const route = path.join('/');
  if (route === 'check-session') return checkSession(request);
  if (route === 'logout') return logout(request);
  const token = readToken(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return forward(request, `/api/admin/${route}`, token);
}

export async function POST(request, context) {
  const { path = [] } = await context.params;
  const route = path.join('/');
  if (route === 'login') return login(request);
  if (route === 'logout') return logout(request);
  const token = readToken(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return forward(request, `/api/admin/${route}`, token);
}

export async function PUT(request, context) {
  const { path = [] } = await context.params;
  const token = readToken(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return forward(request, `/api/admin/${path.join('/')}`, token);
}

export async function PATCH(request, context) {
  const { path = [] } = await context.params;
  const token = readToken(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return forward(request, `/api/admin/${path.join('/')}`, token);
}

export async function DELETE(request, context) {
  const { path = [] } = await context.params;
  const token = readToken(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return forward(request, `/api/admin/${path.join('/')}`, token);
}
