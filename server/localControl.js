// Loopback-only control endpoint: lets a second (lower-integrity) launch ask the running app to show its window
// when Windows blocks the normal 'second-instance' signal (elevated vs normal process).
import express from 'express';

export function isLoopbackAddress(addr) {
  const a = String(addr || '').replace(/^::ffff:/i, '');
  return a === '::1' || /^127\.\d+\.\d+\.\d+$/.test(a);
}

export function createLocalRouter({ onShowWindow }) {
  const router = express.Router();
  router.post('/show-window', (req, res) => {
    // Server listens on 0.0.0.0 (devices/LAN): only a connection from this PC may use this route.
    if (!isLoopbackAddress(req.socket?.remoteAddress)) return res.status(403).json({ ok: false });
    let delivered = false;
    try { delivered = Boolean(onShowWindow && onShowWindow()); } catch { /* ignore */ }
    res.json({ ok: true, delivered });
  });
  return router;
}
