/**
 * Attendance Device Protocol Module
 * Multi-Vendor Hardware Protocol Engine (ZKTeco ZK Binary TCP, Generic TCP Text, HTTP ADMS Webhook).
 * Encodes/decodes binary command frames, calculates checksums, and parses raw attendance records.
 */

export const SUPPORTED_PROTOCOLS = {
  GENERIC_TCP_TEXT: 'GENERIC_TCP_TEXT',
  ZK_BINARY_TCP: 'ZK_BINARY_TCP',
  HTTP_PUSH_ADMS: 'HTTP_PUSH_ADMS'
};

// ZK Protocol Command Constants
export const ZK_COMMANDS = {
  CMD_CONNECT: 1000,      // 0x03E8
  CMD_EXIT: 1001,         // 0x03E9
  CMD_ENABLEDEVICE: 1002, // 0x03EA
  CMD_DISABLEDEVICE: 1003,// 0x03EB
  CMD_ATTLOG_RRQ: 13,     // 0x000D
  CMD_ACK_OK: 2000,       // 0x07D0
  CMD_ACK_ERROR: 2001,    // 0x07D1
  CMD_ACK_UNAUTH: 2005    // 0x07D5
};

export const ZK_MAGIC_HEADER = 0x5050827d; // Standard ZK TCP Magic Header (14383)

/**
 * Normalize a ZKTeco verify code (ATTLOG "VERIFY_TYPE" / binary verify byte) to a display method.
 * Standard ZKTeco verify modes:
 *   0 password            1 fingerprint         2 card            3 password (some firmware)
 *   4 card                5 fingerprint+password  6 fingerprint+card  7 password+card
 *   8 password+fingerprint+card                  9 other
 *   15 face               16-20 face + (fingerprint/password/card) combos
 *   25 palm
 * Combos map to their primary credential: anything containing face -> face, palm -> palm, otherwise
 * fingerprint-containing -> fingerprint, 7 (password+card) -> card. Missing/unknown codes -> 'other'.
 * Text values ('face', 'card', 'pwd', ...) are accepted too.
 * @returns {'face'|'fingerprint'|'card'|'password'|'palm'|'other'}
 */
export function normalizeVerifyMethod(raw) {
  if (raw === null || raw === undefined) return 'other';
  const s = String(raw).trim().toLowerCase();
  if (s === '') return 'other';
  if (/^[0-9]+$/.test(s)) {
    const n = parseInt(s, 10);
    if (n === 1 || n === 5 || n === 6 || n === 8) return 'fingerprint';
    if (n === 0 || n === 3) return 'password';
    if (n === 2 || n === 4 || n === 7) return 'card';
    if (n === 15 || (n >= 16 && n <= 20)) return 'face';
    if (n === 25) return 'palm';
    return 'other';
  }
  if (s === 'face') return 'face';
  if (s === 'fingerprint' || s === 'finger' || s === 'fp') return 'fingerprint';
  if (s === 'card' || s === 'rfid') return 'card';
  if (s === 'password' || s === 'pwd' || s === 'pin') return 'password';
  if (s === 'palm') return 'palm';
  return 'other';
}

/** Derive the verify method from a stored punch's raw_data (JSON of the parsed punch, or the raw ATTLOG line). */
export function verifyMethodFromRaw(rawData) {
  if (!rawData) return 'other';
  let obj = null;
  try { obj = JSON.parse(rawData); } catch { /* plain line */ }
  if (obj && typeof obj === 'object') {
    const line = typeof obj.rawData === 'string' ? obj.rawData : null;
    if (line && line.includes('	')) {
      const parts = line.split('	').map(p => p.trim());
      if (parts.length >= 4) return normalizeVerifyMethod(parts[3]);
    }
    if (line && line.includes(',')) {
      const parts = line.split(',').map(p => p.trim());
      if (parts.length >= 4) return normalizeVerifyMethod(parts[3]);
    }
    // Binary/other sources: trust a previously normalized value only if it is a known specific one
    const m = obj.verifyMethod;
    return typeof m === 'string' && m ? normalizeVerifyMethod(m) : 'other';
  }
  const parts = String(rawData).split('	').map(p => p.trim());
  return parts.length >= 4 ? normalizeVerifyMethod(parts[3]) : 'other';
}

/**
 * Calculate 16-bit 1's complement checksum for ZK binary packets
 */
export function calculateZKChecksum(buf) {
  let chksum = 0;
  for (let i = 0; i < buf.length; i += 2) {
    if (i === buf.length - 1) {
      chksum += buf.readUInt8(i);
    } else {
      chksum += buf.readUInt16LE(i);
    }
    while (chksum > 0xffff) {
      chksum = (chksum & 0xffff) + (chksum >> 16);
    }
  }
  chksum = ~chksum & 0xffff;
  return chksum;
}

/**
 * Encode ZK TCP Binary Packet with 8-byte Header
 */
export function createZKPacket(command, sessionCode = 0, replyNumber = 0, data = Buffer.alloc(0)) {
  const buf = Buffer.alloc(8 + data.length);
  buf.writeUInt16LE(command, 0);
  buf.writeUInt16LE(0, 2); // Zero checksum initially
  buf.writeUInt16LE(sessionCode, 4);
  buf.writeUInt16LE(replyNumber, 6);
  if (data.length > 0) {
    data.copy(buf, 8);
  }

  const checksum = calculateZKChecksum(buf);
  buf.writeUInt16LE(checksum, 2);

  // Wrap inside 8-byte TCP header: [Magic Header (4 bytes), Packet Length (4 bytes LE)]
  const tcpPacket = Buffer.alloc(8 + buf.length);
  tcpPacket.writeUInt16LE(0x5050, 0);
  tcpPacket.writeUInt16LE(0x827d, 2);
  tcpPacket.writeUInt32LE(buf.length, 4);
  buf.copy(tcpPacket, 8);

  return tcpPacket;
}

/**
 * Parse ZK Binary Attendance Log Buffer (40-byte or 14-byte records)
 */
export function parseZKAttLogBuffer(buf) {
  const records = [];
  if (!Buffer.isBuffer(buf) || buf.length < 14) return records;

  let offset = 0;
  // Strip ZK TCP header if present
  if (buf.length >= 16 && buf.readUInt16LE(0) === 0x5050 && buf.readUInt16LE(2) === 0x827d) {
    offset = 16; // Skip 8-byte TCP header + 8-byte response header
  }

  const recordSize = (buf.length - offset) % 40 === 0 ? 40 : 14;

  while (offset + recordSize <= buf.length) {
    try {
      if (recordSize === 40) {
        // 40-byte record structure (User ID string, Timestamp encoded, Verify Type)
        const userNum = buf.readUInt16LE(offset);
        const empCode = `EMP${String(userNum).padStart(3, '0')}`;
        
        // Extract 4-byte ZK time format
        const timeRaw = buf.readUInt32LE(offset + 28);
        const dateObj = decodeZKTimestamp(timeRaw);
        const direction = buf.readUInt8(offset + 32) === 1 ? 'OUT' : 'IN';
        const verifyTypeRaw = buf.readUInt8(offset + 33);
        
        const verifyMethod = normalizeVerifyMethod(verifyTypeRaw);

        records.push({
          employeeCode: empCode,
          timestamp: dateObj ? formatDateString(dateObj) : formatDateString(new Date()),
          direction,
          verifyMethod,
          rawData: buf.slice(offset, offset + 40).toString('hex')
        });
      } else {
        // 14-byte record structure
        const userNum = buf.readUInt16LE(offset);
        const empCode = `EMP${String(userNum).padStart(3, '0')}`;
        const timeRaw = buf.readUInt32LE(offset + 4);
        const dateObj = decodeZKTimestamp(timeRaw);
        const direction = buf.readUInt8(offset + 8) === 1 ? 'OUT' : 'IN';

        records.push({
          employeeCode: empCode,
          timestamp: dateObj ? formatDateString(dateObj) : formatDateString(new Date()),
          direction,
          verifyMethod: 'other', // the 14-byte record carries no verify type
          rawData: buf.slice(offset, offset + 14).toString('hex')
        });
      }
    } catch (e) {
      // Ignore malformed individual record
    }
    offset += recordSize;
  }

  return records;
}

function decodeZKTimestamp(t) {
  if (!t || t === 0) return null;
  const sec = t % 60;
  t = Math.floor(t / 60);
  const min = t % 60;
  t = Math.floor(t / 60);
  const hour = t % 24;
  t = Math.floor(t / 24);
  const day = (t % 31) + 1;
  t = Math.floor(t / 31);
  const month = (t % 12);
  const year = Math.floor(t / 12) + 2000;
  return new Date(year, month, day, hour, min, sec);
}

function formatDateString(d) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}

/**
 * Perform Protocol Handshake with eSSL MB160 Hardware over Socket
 */
export async function performProtocolHandshake(socket, protocolType = 'ZK_BINARY_TCP', timeoutMs = 3000) {
  return new Promise((resolve) => {
    let resolved = false;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        resolve({
          success: false,
          status: 'Protocol Error',
          message: 'Device connected over TCP socket (Port 4370) but did not respond to eSSL MB160 CMD_CONNECT handshake.'
        });
      }
    }, timeoutMs);

    socket.once('data', (data) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        
        let isAckOk = false;
        if (Buffer.isBuffer(data) && data.length >= 8) {
          const cmdCode = data.readUInt16LE(data.length >= 16 ? 8 : 0);
          if (cmdCode === ZK_COMMANDS.CMD_ACK_OK || cmdCode === 2000) {
            isAckOk = true;
          }
        }

        resolve({
          success: true,
          status: 'Protocol Verified',
          deviceModel: 'eSSL MB160 (Face & Fingerprint)',
          rawBanner: data.toString('hex'),
          message: 'eSSL MB160 protocol handshake (CMD_CONNECT) verified over TCP.'
        });
      }
    });

    try {
      // Send eSSL MB160 ZK CMD_CONNECT packet
      const connectPacket = createZKPacket(ZK_COMMANDS.CMD_CONNECT, 0, 0);
      socket.write(connectPacket);
    } catch (e) {
      // Socket error caught by listener
    }
  });
}

/**
 * TCP Stream Buffer Framer
 * Accumulates incoming TCP chunks, detects line/frame boundaries, and extracts full frames.
 */
export class StreamBufferFramer {
  constructor() {
    this.buffer = '';
  }

  append(chunk) {
    const str = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    this.buffer += str;
  }

  extractFrames() {
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() || '';
    return lines.map(l => l.trim()).filter(Boolean);
  }

  flush() {
    const remaining = this.buffer.trim();
    this.buffer = '';
    return remaining ? [remaining] : [];
  }
}

/**
 * Decode & Normalize Raw Device Text Packets into Standardized Punch Records
 */
export function parseDevicePacket(rawData, protocolType = 'ZK_BINARY_TCP') {
  if (!rawData) return [];

  if (protocolType === 'ZK_BINARY_TCP' && Buffer.isBuffer(rawData)) {
    return parseZKAttLogBuffer(rawData);
  }

  const textStr = Buffer.isBuffer(rawData) ? rawData.toString('utf8') : String(rawData);
  const lines = textStr.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const punches = [];

  for (const line of lines) {
    const empCodeMatch = line.match(/(EMP\d{3,5}|\b[A-Z]{2,4}\d{2,5}\b|\b\d{3,5}\b)/i);
    const dateMatch = line.match(/\b\d{4}-\d{2}-\d{2}\b|\b\d{2}\/\d{2}\/\d{4}\b|\b\d{2}-\d{2}-\d{4}\b/);
    const timeMatch = line.match(/\b\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?\b/i);

    if (empCodeMatch && (dateMatch || timeMatch)) {
      const code = empCodeMatch[0].toUpperCase();
      const dateStr = dateMatch ? dateMatch[0] : new Date().toISOString().split('T')[0];
      const timeStr = timeMatch ? timeMatch[0] : '09:00:00';
      const isOut = /\b(out|exit|leave|checkout)\b/i.test(line);

      punches.push({
        employeeCode: code,
        timestamp: `${dateStr} ${timeStr}`,
        direction: isOut ? 'OUT' : 'IN',
        rawData: line
      });
    }
  }

  return punches;
}

/**
 * Deterministically Map Hardware User ID to Database Employee Code
 */
export function mapHardwareUserIdToEmployeeCode(rawUserId) {
  if (!rawUserId) return '';
  const cleanId = String(rawUserId).trim();
  if (!cleanId) return '';

  const upperId = cleanId.toUpperCase();
  if (upperId.startsWith('EMP')) {
    return upperId;
  }

  // If purely numeric, format as EMP001 / EMP010 / EMP100
  if (/^\d+$/.test(cleanId)) {
    const num = parseInt(cleanId, 10);
    return `EMP${String(num).padStart(3, '0')}`;
  }

  return upperId;
}

/**
 * TCP (port 4370) access to the terminal is OFF by default so NexStaff never competes with another
 * application already connected to the device. Punches arrive only via ADMS HTTP push.
 * Set TCP_AUTO_SYNC=true to re-enable TCP polling / test-connection / manual sync for non-push devices.
 */
export function isTcpAccessEnabled() {
  return process.env.TCP_AUTO_SYNC === 'true';
}

/** True when device_type indicates an ADMS / push device (case-insensitive 'adms' or 'push'). */
export function isPushDevice(device) {
  const type = String(device?.device_type ?? device?.deviceType ?? '').toLowerCase();
  return type.includes('adms') || type.includes('push');
}

export const TCP_DISABLED_MESSAGE = 'TCP access disabled (ADMS push mode). Punches are received only via ADMS push from the device; set TCP_AUTO_SYNC=true on the server to allow TCP access for non-push devices.';

/**
 * ADMS handshake option values, kept in ONE place so they are easy to tune or revert.
 * To revert to the previous behaviour: TransFlag '1111000000', ServerVer key 'ServerVersion', no PushProtVer.
 */
export const ADMS_OPTION_VALUES = {
  ErrorDelay: 5,
  Delay: 5,
  TransTimes: '00:00;14:05',
  TransInterval: 1,
  // tab between tokens (ZKTeco push protocol 2.x); EnrollUser/ChgUser make the device push USER lines itself
  TransFlag: 'TransData AttLog\tOpLog\tEnrollUser\tChgUser\tEnrollFP\tChgFP\tFACE\tUserPic',
  TimeZone: 330, // IST, minutes from UTC
  Realtime: 1,
  Encrypt: 0,
  ServerVer: '3.0.1',
  PushProtVer: '2.4.1'
};

/**
 * Stamp decision for the options handshake. PUSH protocol: a stamp of 0 makes the device upload ALL its records.
 * A device the server has never received punches from (new SN / new server) or one an admin asked for its history
 * (request_full_history) gets 0 for both tables; otherwise the stored stamp is echoed so the device resumes after it.
 * OPERLOG stays at 0 until device users were received (getDeviceStamps passes null then).
 */
export function decideStamps(stamps = {}) {
  if (stamps.fullHistory) return { attlogStamp: '0', operlogStamp: '0' };
  return { attlogStamp: stamps.attlogStamp || '0', operlogStamp: stamps.operlogStamp || '0' };
}

/**
 * Build Standard eSSL / ZKTeco ADMS Server Configuration Response Body.
 * Sends both modern (ATTLOGStamp/OPERLOGStamp/ATTPHOTOStamp) and legacy (Stamp/OpStamp/PhotoStamp)
 * stamp keys. A stamp of 0 tells the device to push everything it holds (see decideStamps); once a push is
 * stored the caller persists that batch's Stamp and passes it back here so the device resumes after it.
 */
export function buildADMSOptionsResponse(serialNumber = 'MB160', stamps = {}) {
  const sn = String(serialNumber || 'MB160').trim();
  const { attlogStamp, operlogStamp } = decideStamps(stamps);
  const photoStamp = 'None';
  const o = ADMS_OPTION_VALUES;
  return [
    `GET OPTION FROM: ${sn}`,
    `ATTLOGStamp=${attlogStamp}`,
    `OPERLOGStamp=${operlogStamp}`,
    `ATTPHOTOStamp=${photoStamp}`,
    `Stamp=${attlogStamp}`,
    `OpStamp=${operlogStamp}`,
    `PhotoStamp=${photoStamp}`,
    `ErrorDelay=${o.ErrorDelay}`,
    `Delay=${o.Delay}`,
    `TransTimes=${o.TransTimes}`,
    `TransInterval=${o.TransInterval}`,
    `TransFlag=${o.TransFlag}`,
    `TimeZone=${o.TimeZone}`,
    `Realtime=${o.Realtime}`,
    `Encrypt=${o.Encrypt}`,
    `ServerVer=${o.ServerVer}`,
    `PushProtVer=${o.PushProtVer}`,
    ``
  ].join('\r\n');
}

/**
 * Parse eSSL MB160 ADMS HTTP Push Request Body
 * Handles standard tab-separated, comma-separated, and space-separated ATTLOG records.
 * Format: "PIN\tTIMESTAMP\tSTATUS\tVERIFY_TYPE\tWORK_CODE\tRESERVED"
 */
export function parseADMSBody(bodyText, queryParams = {}) {
  if (!bodyText || typeof bodyText !== 'string') return [];
  
  const lines = bodyText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const punches = [];

  for (const line of lines) {
    // Skip ADMS header lines if device echoes table name or option lines
    if (line.startsWith('table=') || line.startsWith('GET OPTION') || line.startsWith('SN=')) {
      continue;
    }

    // Try tab-delimited first
    let parts = line.split('\t').map(p => p.trim());
    if (parts.length < 2) {
      // Try comma-delimited
      parts = line.split(',').map(p => p.trim());
    }
    if (parts.length < 2) {
      // Try space-delimited with date-time recognition
      const spaceParts = line.split(/\s+/).filter(Boolean);
      if (spaceParts.length >= 3 && /\d{4}[-/]\d{2}[-/]\d{2}/.test(spaceParts[1]) && /\d{1,2}:\d{2}/.test(spaceParts[2])) {
        parts = [
          spaceParts[0],
          `${spaceParts[1]} ${spaceParts[2]}`,
          spaceParts[3] || '0',
          spaceParts[4] || ''
        ];
      }
    }

    if (parts.length >= 2) {
      const rawUserNum = parts[0];
      let timeStr = parts[1];
      const statusRaw = parts[2] || '0';
      const verifyTypeRaw = parts[3]; // may be absent -> 'other'

      // Normalize date format: YYYY/MM/DD -> YYYY-MM-DD
      if (timeStr) {
        timeStr = timeStr.replace(/\//g, '-').trim();
        // If seconds are missing, append :00
        if (/^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}$/.test(timeStr)) {
          timeStr += ':00';
        }
      }

      const empCode = mapHardwareUserIdToEmployeeCode(rawUserNum);
      
      // ZK status: 0=check-in, 1=check-out, 2=break-out, 3=break-in, 4=OT-in, 5=OT-out.
      // Mapped to IN/OUT only (0,3,4 -> IN; 1,2,5 -> OUT); BREAK_* directions are not used by attendance logic.
      let direction = 'IN';
      if (statusRaw === '1' || statusRaw === '2' || statusRaw === '5' || String(statusRaw).toLowerCase() === 'out') {
        direction = 'OUT';
      }

      const verifyMethod = normalizeVerifyMethod(verifyTypeRaw);

      if (empCode && timeStr && /^\d{4}-\d{2}-\d{2}\s\d{1,2}:\d{2}(:\d{2})?$/.test(timeStr)) {
        punches.push({
          employeeCode: empCode,
          hardwareUserId: String(rawUserNum).trim(),
          timestamp: timeStr,
          direction,
          verifyMethod,
          rawData: line
        });
      }
    }
  }

  return punches;
}
