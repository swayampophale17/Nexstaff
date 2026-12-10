/**
 * Attendance Event Service (Server-Sent Events Broadcast Pipeline)
 * Manages real-time LAN subscribers and broadcasts newly stored attendance punches,
 * attendance recalculations, and device status updates to connected client UIs.
 */

let sseClients = [];
const HEARTBEAT_MS = 15000;
let heartbeat = null;

function startHeartbeat() {
  if (heartbeat) return;
  // A comment frame keeps sockets open and lets the browser notice a dead server quickly
  heartbeat = setInterval(() => {
    for (const c of sseClients) { try { c.res.write(': ping\n\n'); } catch { /* purged on close */ } }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
}
function stopHeartbeatIfIdle() {
  if (!sseClients.length && heartbeat) { clearInterval(heartbeat); heartbeat = null; }
}

/**
 * Express SSE Stream Middleware Handler (`GET /api/attendance/events`)
 */
export function handleAttendanceEventsStream(req, res) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();
  req.socket?.setNoDelay?.(true); // no Nagle: every frame leaves immediately
  req.socket?.setKeepAlive?.(true, 10000);

  const clientId = Date.now() + Math.random();
  const newClient = { id: clientId, res };
  sseClients.push(newClient);

  // Send initial connection handshake frame
  res.write('retry: 1000\n'); // the browser reconnects after 1 s
  res.write(`event: connected\ndata: ${JSON.stringify({ clientId, timestamp: new Date().toISOString() })}\n\n`);

  req.on('close', () => {
    sseClients = sseClients.filter(c => c.id !== clientId);
    stopHeartbeatIfIdle();
  });
  startHeartbeat();
}

/**
 * Get active subscriber count for system health checks
 */
export function getActiveSseClientCount() {
  return sseClients.length;
}

/**
 * Broadcast Event Frame to all connected LAN NexStaff client UIs
 */
export function broadcastAttendanceEvent(eventType, payload = {}) {
  const dataString = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  sseClients.forEach(client => {
    try {
      client.res.write(dataString);
    } catch (err) {
      // Dead client connection auto-purged on close event
    }
  });
}

/**
 * Specific Event Helper Shortcuts
 */
export function broadcastPunchReceived(punch) {
  broadcastAttendanceEvent('attendance_punch', punch);
}

export function broadcastAttendanceUpdated(meta = {}) {
  broadcastAttendanceEvent('attendance:updated', meta);
}

export function broadcastDeviceStatus(deviceId, status) {
  broadcastAttendanceEvent('device:status-changed', { deviceId, status });
}
