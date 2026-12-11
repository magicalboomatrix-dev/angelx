'use client';
import { useAdmin } from '../../components/AdminContext';
import PageHeader from '../../components/PageHeader';
import { CredentialsCard, TwoFactorCard, SessionsCard } from '../../components/SecurityCards';

// Signed-in admin's own account page (admins also reach this from Settings > Security)
export default function AdminProfilePage() {
  const { admin } = useAdmin();

  return (
    <>
      <PageHeader title="My Profile" subtitle={admin.email} icon="user-shield" />
      <div style={{ maxWidth: 640 }}>
        <CredentialsCard email={admin.email} canChangeEmail={admin.isAdmin} />
        <TwoFactorCard />
        <SessionsCard />
      </div>
    </>
  );
}
