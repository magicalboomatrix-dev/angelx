// Admin layout: no footer, independent from main layout
import ToastProvider from '@/app/components/ToastProvider';
import styles from './admin.module.css';

export default function AdminLayout({ children }) {
  return (
    <ToastProvider>
      <div className={`${styles.adminLayout} min-h-screen`}>{children}</div>
    </ToastProvider>
  );
}
