import fs from 'fs';
import path from 'path';
import { dbPath } from './db.js';

/**
 * ADMS connectivity diagnostics: pure helpers (aspx mapping, loopback / TLS detection),
 * a small rotating file logger (<dataDir>\logs\adms.log) and HTTP-server hooks that log what the
 * terminal actually sends (or fails to send) to the server port.
 */

/** Map `/iclock/cdata.aspx?x=1` to `/iclock/cdata?x=1` (case-insensitive); other URLs are returned unchanged. */
export function stripAspx(url) {
  return String(url || '').replace(/^([^?#]*?)\.aspx(?=[?#]|$)/i, '$1');
}

export function isLoopbackIp(ip) {
  const s = String(ip || '').replace(/^::ffff:/i, '');
  return s === '::1' || s === 'localhost' || /^127\./.test(s);
}

/** True when the first bytes look like a TLS record (0x16 0x03 = handshake, SSL3/TLS). */
export function isTlsHandshake(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 2 && buf[0] === 0x16 && buf[1] === 0x03;
}

const tidy = (s) => String(s).replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, '?');

/** Rotating line logger: adms.log, adms.log.1 ... adms.log.<keep> (newest first). */
export function createAdmsLogger({ dir, maxBytes = 5 * 1024 * 1024, keep = 3, echo = true } = {}) {
  const file = path.join(dir, 'adms.log');
  let ready = false;
  const ensure = () => {
    if (!ready) { fs.mkdirSync(dir, { recursive: true }); ready = true; }
  };
  const rotate = () => {
    for (let i = keep; i >= 1; i--) {
      const from = i === 1 ? file : `${file}.${i - 1}`;
      const to = `${file}.${i}`;
      if (fs.existsSync(from)) {
        try { fs.rmSync(to, { force: true }); fs.renameSync(from, to); } catch { /* ignore */ }
      }
    }
  };
  return {
    file,
    log(message) {
      const line = `[${new Date().toISOString()}] ${message}`;
      if (echo) console.log(`[ADMS-DIAG] ${line}`);
      try {
        ensure();
        let size = 0;
        try { size = fs.statSync(file).size; } catch { /* not created yet */ }
        if (size + line.length > maxBytes) rotate();
        fs.appendFileSync(file, line + '\n');
      } catch (e) {
        console.error('[ADMS-DIAG] could not write log file:', e.message);
      }
    },
    /** Last `n` lines, oldest first (reads rotated files when the current one is short). */
    tail(n = 100) {
      const count = Math.max(1, Math.min(2000, Number(n) || 100));
      let out = [];
      for (const f of [file, ...Array.from({ length: keep }, (_, i) => `${file}.${i + 1}`)]) {
        if (out.length >= count) break;
        try {
          const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
          out = lines.concat(out);
        } catch { /* missing */ }
      }
      return out.slice(-count);
    }
  };
}

let singleton = null;
export function getAdmsLogger() {
  if (!singleton) singleton = createAdmsLogger({ dir: path.join(path.dirname(dbPath), 'logs') });
  return singleton;
}

/** Express middleware: log every non-loopback request (body preview for /iclock) once it finishes. */
export function admsRequestLogger(logger = getAdmsLogger()) {
  return (req, res, next) => {
    const ip = req.socket?.remoteAddress;
    if (isLoopbackIp(ip)) return next();
    if (req.socket) req.socket.__admsRequests = (req.socket.__admsRequests || 0) + 1;
    let done = false;
    const report = (state) => {
      if (done) return;
      done = true;
      const url = req.originalUrl || req.url;
      // The log is for the machine: app (/api) traffic is kept out unless it failed
      if (!/^\/iclock/i.test(url) && res.statusCode < 500) return;
      let msg = `${req.method} ${url} ip=${String(ip).replace(/^::ffff:/, '')} content-type=${req.headers['content-type'] || '-'} length=${req.headers['content-length'] || 0} status=${res.statusCode}${state}`;
      if (/^\/iclock/i.test(url)) {
        const b = typeof req.body === 'string' ? req.body : (req.body && Object.keys(req.body).length ? JSON.stringify(req.body) : '');
        if (b) msg += ` body="${tidy(b.slice(0, 200))}"`;
      }
      logger.log(msg);
    };
    res.on('finish', () => report(''));
    res.on('close', () => report(' (closed early)'));
    next();
  };
}

/** Hook raw connection / parse-error diagnostics onto an http.Server. */
export function attachConnectionDiagnostics(server, logger = getAdmsLogger()) {
  server.on('connection', (socket) => {
    const ip = String(socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (isLoopbackIp(ip)) return;
    let gotData = false;
    // Extra listener only peeks: the HTTP parser has its own 'data' listener, so nothing is consumed.
    socket.once('data', (chunk) => {
      gotData = true;
      if (isTlsHandshake(chunk)) logger.log(`TLS/HTTPS handshake attempted from ${ip}, disable HTTPS on the device`);
    });
    socket.once('close', () => {
      if (!gotData && !socket.__admsRequests) logger.log(`connection from ${ip} closed without sending any request`);
    });
  });
  server.on('clientError', (err, socket) => {
    const ip = String(socket.remoteAddress || '').replace(/^::ffff:/, '');
    if (!isLoopbackIp(ip)) logger.log(`clientError from ${ip}: ${err.code || ''} ${err.message}`);
    if (socket.writable && !socket.destroyed) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
}
