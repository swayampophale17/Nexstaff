import { useEffect, useState } from 'react';
import { apiRequest, getAuthToken } from '../config/api';

// One shared license status for the whole UI (banner, Settings > License, print buttons)
let current = null;
const listeners = new Set();
let timer = null;

export function setLicenseStatus(st) { current = st; listeners.forEach((fn) => fn(st)); }
export async function refreshLicense() {
  if (!getAuthToken()) return current;
  try { setLicenseStatus(await apiRequest('/license')); } catch { /* keep the last known state */ }
  return current;
}

/** Non-hook check (event handlers, data loaders): true while the licence is not loaded yet (the server enforces anyway). */
export const hasFeatureNow = (id) => !current?.enabledFeatures || current.enabledFeatures.includes(id);

/** Returns { license, blocked, locked, refresh }. locked (= blocked) = trial ended, subscription over, PC date wrong or invalid license: the app shows only the lock screen. */
export function useLicense() {
  const [st, setSt] = useState(current);
  useEffect(() => {
    listeners.add(setSt);
    if (!current) refreshLicense();
    const onLocked = () => refreshLicense();
    window.addEventListener('nexstaff:license-locked', onLocked);
    if (!timer) timer = setInterval(refreshLicense, 5 * 60 * 1000);
    return () => {
      listeners.delete(setSt);
      window.removeEventListener('nexstaff:license-locked', onLocked);
      if (!listeners.size && timer) { clearInterval(timer); timer = null; }
    };
  }, []);
  return { license: st, features: st?.enabledFeatures || null, hasFeature: (id) => !st?.enabledFeatures || st.enabledFeatures.includes(id), blocked: Boolean(st?.locked || st?.blocked), locked: Boolean(st?.locked || st?.blocked), loaded: st !== null, refresh: refreshLicense };
}
