'use client';
// Re-export the canonical provider so both import paths
// (@/components/ToastProvider and @/app/components/ToastProvider) share it.
export { ToastProvider, useToast } from '@/components/ToastProvider';
export { default } from '@/components/ToastProvider';
