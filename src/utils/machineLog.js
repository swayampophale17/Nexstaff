// Turns the server's ADMS diagnostic log into plain-language rows for Settings > Advanced > Machine log.
// Only attendance-machine lines are kept (/iclock requests, SERVER_START, HISTORY_*, connection problems); app (/api) traffic is dropped.

const TS = /^\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]\s*(.*)$/;
const PUNCH_TIME = /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/g;

export function describeMachineLine(line) {
  const m = TS.exec(String(line || ''));
  if (!m) return null;
  const [, time, msg] = m;
  const row = (text) => ({ time, text, raw: String(line) });

  if (/^SERVER_START\b/.test(msg)) return row('Server started');
  if (/^HISTORY_REQUEST_ON_START\b/.test(msg)) return row('Old punches requested from the machine');
  if (/^HISTORY_REPLY\b/.test(msg)) return row(/status=(?:0|OK)\b/i.test(msg) || /Return=0/i.test(msg) ? 'Machine answered the history request' : 'Machine replied to the history request');
  if (/^HISTORY_ROWS\b/.test(msg)) {
    const n = /stored=(\d+)/.exec(msg);
    return row(n ? `${n[1]} old punch${n[1] === '1' ? '' : 'es'} saved` : 'Old punches saved');
  }
  if (/^HISTORY_/.test(msg)) return row('History request update');
  if (/^(TLS\/HTTPS|connection from|clientError)/.test(msg)) return row('Connection problem');

  const req = /^(GET|POST)\s+(\S+)/.exec(msg);
  if (!req || !/^\/iclock/i.test(req[2])) return null; // app traffic and anything else is not a machine line
  const [, method, url] = req;
  const path = url.split('?')[0].toLowerCase();
  const query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
  const body = /body="([^"]*)"/.exec(msg)?.[1] || '';
  const table = (/(?:^|&)table=([^&]+)/i.exec(query)?.[1] || '').toUpperCase();

  if (path.endsWith('/cdata') && method === 'POST') {
    if (table === 'ATTLOG') {
      const n = body.length < 200 ? (body.match(PUNCH_TIME) || []).length : 0;
      return row(n > 0 ? `${n} punch${n === 1 ? '' : 'es'} received` : 'Punches received');
    }
    if (table === 'OPERLOG' || table === 'USERINFO' || /\bUSER PIN=/i.test(body)) return row('Users imported');
    return row('Machine sent data');
  }
  if (path.endsWith('/cdata') || path.endsWith('/getrequest')) return row('Machine checked in');
  if (path.endsWith('/devicecmd') || path.endsWith('/querydata')) return row('Command done');
  return row('Machine checked in');
}

/** Newest first; at most `max` rows. */
export function machineLogRows(lines, max = 100) {
  const out = [];
  for (const l of lines || []) { const r = describeMachineLine(l); if (r) out.push(r); }
  return out.reverse().slice(0, max);
}
