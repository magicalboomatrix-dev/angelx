'use client';
import { createContext, useContext } from 'react';

// Provided by the admin shell: { admin: { email, role, isAdmin }, summary, refreshQueue, health }
// Single canonical context: src/app/components/AdminContext re-exports this
// module so every import path shares one context instance.
export const AdminContext = createContext(null);

const FALLBACK = {
  admin: { email: '', role: 'admin', isAdmin: false },
  summary: null,
  refreshQueue: async () => {},
  health: null,
  setDirtySections: () => {},
};

export const useAdmin = () => useContext(AdminContext) || FALLBACK;
