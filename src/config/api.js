/**
 * Centralized API Client & Server Configuration for NexStaff (Single-PC Production Architecture)
 * The app always talks to the embedded Express server: same origin when served over http(s), otherwise localhost:<port>.
 */

const TOKEN_KEY = 'nexstaff_token';

// Session token lives in sessionStorage: cleared when the window closes, not shared across tabs/PCs.
export function getAuthToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || '';
  } catch (e) {
    return '';
  }
}

const BOOT_KEY = 'nexstaff_boot';
export function getCurrentBootId() {
  try { return (typeof window !== 'undefined' && window.nexstaff?.bootId) || ''; } catch { return ''; }
}
export function getStoredBootId() {
  try { return sessionStorage.getItem(BOOT_KEY) || ''; } catch { return ''; }
}

// Legacy builds kept the token in localStorage: remove it so nothing persists across browser restarts
try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem('token'); } catch { /* storage unavailable */ }

export function setAuthToken(token) {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(BOOT_KEY, getCurrentBootId());
  } catch (e) {
    // Storage unavailable
  }
}

export function clearAuthToken() {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(BOOT_KEY);
  } catch (e) {
    // Storage unavailable
  }
}

// Desk binding supplied by the Electron preload (empty in a plain browser)
export function getClientBinding() {
  try { return (typeof window !== 'undefined' && window.nexstaff?.clientBinding) || ''; } catch { return ''; }
}

// SSE cannot send headers: token and desk binding travel in the query string
export function sseQuery() {
  const cb = getClientBinding();
  return `token=${encodeURIComponent(getAuthToken())}${cb ? `&cb=${encodeURIComponent(cb)}` : ''}`;
}

const DEV_UI_PORT = '3000';

// The server port comes from the desktop preload (or VITE_SERVER_PORT in dev); default 8888.
export function getServerPort() {
  const p = (typeof window !== 'undefined' && window.nexstaffDesktop?.port) || import.meta.env?.VITE_SERVER_PORT;
  return String(p || 8888);
}

export function getApiBaseUrl() {
  if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && location.port !== DEV_UI_PORT) {
    return `${location.origin}/api`;
  }
  return `http://localhost:${getServerPort()}/api`;
}

export async function testServerConnection() {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`${getApiBaseUrl()}/health`, { signal: controller.signal });
    clearTimeout(timeoutId);
    if (res.ok) {
      const data = await res.json();
      return { success: true, ...data };
    }
    return { success: false, error: `HTTP ${res.status}: Connection failed` };
  } catch (err) {
    return { success: false, error: err.name === 'AbortError' ? 'Connection timed out' : 'Server offline' };
  }
}

export async function apiRequest(endpoint, method = 'GET', body = null) {
  const baseUrl = getApiBaseUrl();
  const url = `${baseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

  const options = {
    method,
    headers: {
      'Content-Type': 'application/json'
    }
  };
  const token = getAuthToken();
  const binding = getClientBinding();
  if (binding) options.headers['X-Client-Binding'] = binding;
  if (token) {
    options.headers.Authorization = `Bearer ${token}`;
  }

  if (body) {
    options.body = JSON.stringify(body);
  }

  const res = await fetch(url, options);
  if (res.status === 401 && token && endpoint !== '/auth/login') {
    // Session expired or revoked: drop the token and let the app return to the login screen
    clearAuthToken();
    window.dispatchEvent(new Event('nexstaff:unauthorized'));
  }
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({ error: res.statusText }));
    // Locked license (trial over / subscription ended / PC date wrong): the app swaps to its lock screen
    if (res.status === 402 && errorData.code === 'license_locked') window.dispatchEvent(new Event('nexstaff:license-locked'));
    // Feature not in the installed plan: the UI hides it; refresh the licence so the hiding catches up
    if (res.status === 403 && errorData.code === 'feature_not_in_plan') window.dispatchEvent(new Event('nexstaff:license-locked'));
    const err = new Error(errorData.error || `API Request failed with status ${res.status}`);
    if (errorData.code) err.code = errorData.code;
    throw err;
  }

  return res.json();
}

/**
 * Attendance Device API Helper Functions
 */
export async function discoverDevices() {
  return apiRequest('/devices/discover', 'GET');
}

export async function testDeviceConnectionDetailed(deviceConfig) {
  if (deviceConfig?.id) {
    return apiRequest(`/devices/${deviceConfig.id}/test-connection`, 'POST');
  }
  return apiRequest('/devices/test-connection', 'POST', deviceConfig);
}

export async function syncDeviceLogsDetailed(deviceId) {
  return apiRequest(`/devices/${deviceId}/sync`, 'POST');
}
