'use client';

export function clearAdminSession() {
  if (typeof window !== 'undefined') {
    localStorage.removeItem('admin_token');
    localStorage.removeItem('admin_user');
  }
}

export async function ensureAdminSession({ forceRefresh = false } = {}) {
  if (typeof window === 'undefined') {
    return null;
  }

  // Check with the proxy (reads httpOnly adminToken cookie)
  try {
    const res = await fetch('/api/admin/check-session', {
      cache: 'no-store',
      credentials: 'include',
    });
    if (res.ok) {
      const data = await res.json();
      if (data.valid) return data.email; // or any truthy value
    }
  } catch {
    // network error
  }

  return null;
}