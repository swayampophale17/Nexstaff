/** Startup auth policy. Electron: resume only a reload of the same launch (matching bootId), else ask the password.
 *  Browser: resume a stored session token (sessionStorage) and let /auth/me decide. */
export function decideStartupMode({ hasToken, storedBootId, bootId, isElectron }) {
  if (!hasToken) return 'login';
  if (!isElectron) return 'resume';
  return bootId && storedBootId === bootId ? 'resume' : 'require-password';
}
