// Tiny append-only launch log (<Data>\logs\app.log) + pure helpers for the single-instance path.
import fs from 'fs';
import path from 'path';

/** Loopback request that asks the running app to show its window. Always resolves (never rejects). */
export function postShowWindow(port, { timeoutMs = 2000, httpMod } = {}) {
  return new Promise((resolve) => {
    const finish = (v) => resolve(v);
    const run = (http) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/local/show-window', method: 'POST', timeout: timeoutMs }, (res) => {
        res.resume();
        res.on('end', () => finish({ ok: res.statusCode === 200, status: res.statusCode }));
      });
      req.on('timeout', () => { req.destroy(); finish({ ok: false, status: 'timeout' }); });
      req.on('error', (e) => finish({ ok: false, status: 'error:' + (e.code || e.message) }));
      req.end();
    };
    if (httpMod) run(httpMod); else import('http').then((m) => run(m.default || m));
  });
}

/** Append one timestamped line to <dir>\app.log; never throws. */
export function appendLaunchLog(dir, line) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'app.log'), `${new Date().toISOString()} [launch pid=${process.pid}] ${line}\n`);
  } catch { /* best effort */ }
}

export function hasFlag(argv, flag) {
  return Array.isArray(argv) && argv.some((a) => String(a).toLowerCase() === flag.toLowerCase());
}
