// The sections of the settings page, listed in the sidebar. `fields` are the settings each one saves.
export const SETTINGS_SECTIONS = [
  { id: 'payments', label: 'Payments & wallets', icon: 'wallet', fields: ['rate', 'depositMin', 'withdrawMin', 'trc20Address', 'trc20QrUrl', 'erc20Address', 'erc20QrUrl'] },
  { id: 'content', label: 'App content', icon: 'mobile-alt', fields: ['supportUrl'] },
  { id: 'security', label: 'Security', icon: 'shield-alt' },
  { id: 'history', label: 'History', icon: 'history' },
];

// Links from before the sections were reorganised
const OLD_TABS = { general: 'payments', rates: 'payments', crypto: 'payments', moderators: 'security' };

export const settingsSection = (requested) => SETTINGS_SECTIONS.find((s) => s.id === (OLD_TABS[requested] || requested)) || SETTINGS_SECTIONS[0];
