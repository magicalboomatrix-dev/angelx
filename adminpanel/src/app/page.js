import { redirect } from 'next/navigation';

// The coin-style admin panel is the primary admin UI; its layout checks the
// session and sends signed-out visitors to /admin/login. The legacy
// /dashboard screens remain reachable by URL.
export default function HomePage() {
  redirect('/admin');
}
