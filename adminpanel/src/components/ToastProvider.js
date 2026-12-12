'use client';
import { createContext, useCallback, useContext, useMemo } from 'react';
import toast, { Toaster } from 'react-hot-toast';

// Single canonical toast context: src/app/components/ToastProvider re-exports
// this module so every import path shares one context/provider.
const ToastContext = createContext(null);

const FALLBACK = {
  showToast: () => {},
  toast: { success: () => {}, error: () => {}, warning: () => {}, info: () => {} },
};

export function ToastProvider({ children }) {
  const showToast = useCallback((message, type = 'info') => {
    if (type === 'success') toast.success(message);
    else if (type === 'error') toast.error(message);
    else if (type === 'warning') toast(message, { icon: '⚠' });
    else toast(message);
  }, []);

  const value = useMemo(() => ({
    showToast,
    toast: {
      success: (msg) => showToast(msg, 'success'),
      error: (msg) => showToast(msg, 'error'),
      warning: (msg) => showToast(msg, 'warning'),
      info: (msg) => showToast(msg, 'info'),
    },
  }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            background: '#0f172a',
            color: '#f1f5f9',
            border: '1px solid #1e293b',
          },
          success: {
            iconTheme: { primary: '#10b981', secondary: '#0f172a' },
          },
          error: {
            iconTheme: { primary: '#fb7185', secondary: '#0f172a' },
          },
        }}
      />
    </ToastContext.Provider>
  );
}

export default ToastProvider;

export function useToast() {
  return useContext(ToastContext) || FALLBACK;
}
