import os from 'os';
import dgram from 'dgram';
import { execFile } from 'child_process';

const VIRTUAL_RE = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Docker|Loopback|Bluetooth|TAP|Tailscale|ZeroTier|vbox/i;
const GENERIC_NAME_RE = /^(ethernet|local area connection|wi-?fi|wlan|en\d|eth\d)[\s\d()#-]*$/i;
const CACHE_MS = 60_000;
const PS_TIMEOUT_MS = 4000;

function rank(name) {
  if (/wi-?fi|wlan|wireless/i.test(name)) return 1;
  if (/ethernet|^eth|^en\d|lan/i.test(name)) return 0;
  return 2;
}

// 'Ethernet' | 'Wi-Fi' | '' from Windows MediaType/PhysicalMediaType, else from the interface name
export function adapterType(name, mediaType = '') {
  if (/802\.11/.test(mediaType)) return 'Wi-Fi';
  if (/802\.3/.test(mediaType) && !/wi-?fi|wlan|wireless/i.test(name)) return 'Ethernet';
  if (/wi-?fi|wlan|wireless/i.test(name)) return 'Wi-Fi';
  if (/ethernet|^eth|^en\d|lan/i.test(name)) return 'Ethernet';
  return '';
}

// Pure builder. active = { address } from detection; mediaTypes = { [ifaceName]: MediaType }.
export function buildServerAddresses(interfaces = os.networkInterfaces(), active = null, mediaTypes = {}) {
  const out = [];
  for (const [name, addrs] of Object.entries(interfaces || {})) {
    if (VIRTUAL_RE.test(name)) continue;
    for (const a of addrs || []) {
      if (!(a.family === 'IPv4' || a.family === 4) || a.internal || !a.address) continue;
      if (a.address.startsWith('169.254.')) continue;
      if (a.address.startsWith('192.168.56.') && GENERIC_NAME_RE.test(name)) continue;
      out.push({ name, address: a.address, type: adapterType(name, mediaTypes[name]) });
    }
  }
  out.sort((x, y) => rank(x.name) - rank(y.name));
  let idx = active?.address ? out.findIndex((a) => a.address === active.address) : -1;
  const isActive = idx >= 0;
  if (!isActive) idx = out.length ? 0 : -1;
  return out
    .map((a, i) => {
      const r = { ...a, recommended: i === idx };
      if (i === idx) r.reason = `${isActive ? 'Active connection' : 'Best guess'}${a.type ? ` (${a.type})` : ''}`;
      return r;
    })
    .sort((x, y) => Number(y.recommended) - Number(x.recommended));
}

// Local address the OS would route to the internet from (UDP connect sends no packet)
export function udpLocalAddress(host = '8.8.8.8', port = 53, create = dgram.createSocket) {
  return new Promise((resolve) => {
    let sock;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { sock?.close(); } catch { /* already closed */ }
      resolve(v);
    };
    try {
      sock = create('udp4');
      sock.on('error', () => finish(null));
      sock.connect(port, host, () => {
        try { finish(sock.address().address || null); } catch { finish(null); }
      });
      setTimeout(() => finish(null), 1500).unref?.();
    } catch {
      finish(null);
    }
  });
}

const PS_SCRIPT = `
$ErrorActionPreference='Stop'
$r = Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
$ip = $null
if ($r) { $ip = (Get-NetIPAddress -InterfaceIndex $r.InterfaceIndex -AddressFamily IPv4 | Select-Object -First 1).IPAddress }
$ad = @(Get-NetAdapter | ForEach-Object { @{ name=$_.Name; media=[string]$_.MediaType; phys=[string]$_.PhysicalMediaType } })
@{ routeAddress=$ip; adapters=$ad } | ConvertTo-Json -Compress -Depth 4
`;

export function runPowerShell(script = PS_SCRIPT) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: PS_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
          if (err) return resolve(null);
          try { resolve(JSON.parse(String(stdout).trim())); } catch { resolve(null); }
        });
    } catch {
      resolve(null);
    }
  });
}

let psCache = { at: 0, value: undefined };
export function resetServerAddressCache() { psCache = { at: 0, value: undefined }; }

async function windowsInfo(ps, now) {
  if (psCache.value !== undefined && now - psCache.at < CACHE_MS) return psCache.value;
  const value = await Promise.resolve().then(ps).catch(() => null);
  psCache = { at: now, value };
  return value;
}

// Async entry point used by the API. Deps are injectable for tests.
export async function getServerAddresses({ interfaces, udp = udpLocalAddress, ps = runPowerShell, now = Date.now() } = {}) {
  const ifaces = interfaces || os.networkInterfaces();
  const info = await windowsInfo(ps, now);
  const mediaTypes = {};
  for (const a of info?.adapters || []) mediaTypes[a.name] = a.media || a.phys || '';
  let address = await Promise.resolve().then(udp).catch(() => null);
  if (!address || address === '0.0.0.0') address = info?.routeAddress || null;
  return buildServerAddresses(ifaces, address ? { address } : null, mediaTypes);
}
