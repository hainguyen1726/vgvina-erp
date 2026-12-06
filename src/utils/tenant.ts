export const isHkdSite = (): boolean => {
  if (typeof window === 'undefined') return false;
  return (
    window.location.hostname === 'hkd.vgvina.com' ||
    window.location.hostname.includes('hkd')
  );
};
