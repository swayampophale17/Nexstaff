import net from 'net';

/** Reachability probe: TCP connect then close. Never sends data (the machine may be busy with another app). */
export function probeTcp(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok) => { if (!done) { done = true; socket.destroy(); resolve(ok); } };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

/** True when any of the ports accepts a connection (tried in parallel). */
export async function probeDevice(host, ports = [4370, 80], timeoutMs = 2000) {
  const results = await Promise.all(ports.map((p) => probeTcp(host, p, timeoutMs)));
  return results.some(Boolean);
}
