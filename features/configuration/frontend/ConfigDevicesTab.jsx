import { useState, useEffect, useRef } from 'react';
import { useApp } from '../../../src/AppContext';
import { Card, Button, Badge, Modal, Input, Select } from '../../../src/components/Common';
import { Plus, Copy, Check, XCircle, Radio, Users, History } from 'lucide-react';
import { formatDateTime, formatLocalStamp } from '../../../src/utils/formatters';
import { apiRequest, testDeviceConnectionDetailed } from '../../../src/config/api';

export function ServerAddressBlock({ addresses, port, hint = 'Enter this on the machine: Comm → Cloud Server (Domain name OFF, HTTPS OFF)' }) {
  const [copied, setCopied] = useState('');
  const list = Array.isArray(addresses) ? addresses : [];
  const primary = list.find((a) => a.recommended) || list[0] || null;
  const others = list.filter((a) => a !== primary);
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied(''), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  const line = (a) => `${a.address} : ${port}`;
  if (!primary) {
    return <p className="text-xs text-[var(--text-3)]">No network address detected. Connect this PC to the same network as the device.</p>;
  }
  return (
    <div className="space-y-2">
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
        <div className="text-xs text-[var(--text-3)]">Recommended server address{primary.reason ? ` - ${primary.reason}` : primary.name ? ` (${primary.name})` : ''}</div>
        <div className="mt-1 flex items-center justify-between gap-2">
          <span className="truncate font-mono text-sm font-semibold text-[var(--text)]">{line(primary)}</span>
          <Button size="sm" variant="ghost" iconOnly icon={copied === line(primary) ? Check : Copy} onClick={() => copy(line(primary))} aria-label="Copy server address" />
        </div>
      </div>
      <p className="text-xs text-[var(--text-2)]">{hint}</p>
      {others.length > 0 && (
        <details className="text-xs text-[var(--text-3)]">
          <summary className="cursor-pointer">Other addresses</summary>
          <ul className="mt-1 space-y-1">
            {others.map((a) => (
              <li key={`${a.name}-${a.address}`} className="flex items-center justify-between gap-2">
                <span className="font-mono">{line(a)}{a.name ? ` (${a.type ? `${a.type}, ` : ''}${a.name})` : ''}</span>
                <Button size="sm" variant="ghost" iconOnly icon={copied === line(a) ? Check : Copy} onClick={() => copy(line(a))} aria-label={`Copy ${a.address}`} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const CMD_TONE = { Pending: 'warning', Sent: 'info', Done: 'success', Failed: 'danger' };

// Known terminals (by serial number) with a button that queues "import users" for the next device poll
function ImportUsersCard() {
  const [devices, setDevices] = useState([]);
  const [busySn, setBusySn] = useState('');
  const [message, setMessage] = useState('');
  const [historySn, setHistorySn] = useState('');
  const [historyFrom, setHistoryFrom] = useState(`${new Date().getFullYear() - 1}-01-01`);

  const load = () => apiRequest('/devices/adms/devices')
    .then((list) => setDevices(Array.isArray(list) ? list : []))
    .catch(() => { /* keep previous list */ });

  useEffect(() => {
    load();
    const t = setInterval(load, 5000); // pick up Pending -> Sent -> Done
    return () => clearInterval(t);
  }, []);

  const queueImport = async (sn) => {
    setBusySn(sn);
    setMessage('');
    try {
      const res = await apiRequest(`/devices/adms/${encodeURIComponent(sn)}/import-users`, 'POST', {});
      setMessage(res?.alreadyQueued
        ? `An import is already queued for ${sn}.`
        : `Import queued for ${sn}. The machine picks it up on its next check-in (about 10-30 seconds).`);
      await load();
    } catch (err) {
      setMessage(err.message || 'Failed to queue import.');
    } finally {
      setBusySn('');
    }
  };

  const queueHistory = async () => {
    const sn = historySn;
    setBusySn(sn);
    setMessage('');
    try {
      await apiRequest(`/devices/adms/${encodeURIComponent(sn)}/request-history`, 'POST', { from: historyFrom });
      setMessage(`History requested from ${sn} (since ${historyFrom}). The machine picks it up on its next check-in; punches arrive in the background.`);
      setHistorySn('');
      await load();
    } catch (err) {
      setMessage(err.message || 'Failed to request history.');
    } finally {
      setBusySn('');
    }
  };

  return (
    <Card title="Import users from machine">
      <Modal
        isOpen={Boolean(historySn)}
        onClose={() => setHistorySn('')}
        title="Request history from machine"
        footer={<><Button variant="secondary" onClick={() => setHistorySn('')}>Cancel</Button><Button onClick={queueHistory} loading={busySn === historySn} disabled={!historyFrom}>Request history</Button></>}
      >
        <label className={labelCls} htmlFor="history-from">Get punches from</label>
        <Input id="history-from" type="date" value={historyFrom} onChange={(e) => setHistoryFrom(e.target.value)} />
        <p className="mt-3 text-xs text-[var(--text-2)]">Works only if the machine's firmware supports it; records already in NexStaff are skipped.</p>
      </Modal>
      <p className="mb-3 text-xs text-[var(--text-2)]">
        Asks the machine to send its enrolled users. New people are added as employees marked <strong>Needs setup</strong> (salary 0) and earlier unmatched punches are attached.
      </p>
      {message && <p role="status" className="mb-3 text-xs text-[var(--text)]">{message}</p>}
      {devices.length === 0 ? (
        <p className="text-sm text-[var(--text-3)]">No machine has connected yet. Once a device checks in, it appears here.</p>
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {devices.map((d) => (
            <li key={d.sn} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1 basis-48">
                <div className="font-mono text-sm font-semibold text-[var(--text)]">{d.sn}</div>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-[var(--text-3)]">
                  {d.lastCommand
                    ? <><Badge tone={CMD_TONE[d.lastCommand.status] || 'neutral'} size="sm">{d.lastCommand.status}</Badge><span>{formatDateTime(d.lastCommand.done_at || d.lastCommand.sent_at || d.lastCommand.created_at)}</span></>
                    : <span>No import requested yet</span>}
                </div>
              </div>
              <Button size="sm" variant="secondary" icon={Users} loading={busySn === d.sn} onClick={() => queueImport(d.sn)}>
                Import users from machine
              </Button>
              <Button size="sm" variant="secondary" icon={History} onClick={() => setHistorySn(d.sn)}>
                Request history from machine…
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Stat({ label, children }) {
  return (
    <div>
      <div className="text-xs text-[var(--text-3)]">{label}</div>
      <div className="mt-0.5 text-sm font-medium text-[var(--text)]">{children}</div>
    </div>
  );
}

const labelCls = 'mb-1 block text-xs font-medium text-[var(--text-2)]';

const WAIT_FOR_DEVICE_MS = 60000;
const SILENT_HINT = 'Check Cloud Server IP:port on the machine (must be <this PC IP>:8888) and the firewall';

/** Seconds since an ISO time, re-rendered every second. */
function useSecondsAgo(iso) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? null : Math.max(0, Math.round((now - ms) / 1000));
}

/** "Check connection": server pings the machine, then we wait up to 60 s for its next request (live via SSE / polling). */
function CheckConnection({ status }) {
  const [phase, setPhase] = useState('idle'); // idle | checking | waiting | connected | failed
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const startedAt = useRef(0);
  const sn = status?.serialNumber;
  const heardAgo = useSecondsAgo(status?.lastSeen);

  const run = async () => {
    if (!sn) return;
    setError(''); setResult(null); setPhase('checking');
    startedAt.current = Date.now();
    try {
      const r = await apiRequest(`/devices/${encodeURIComponent(sn)}/check`, 'POST', {});
      setResult(r);
      setPhase(r.state === 'connected' ? 'connected' : 'waiting');
    } catch (e) {
      setError(e?.message || 'Check failed'); setPhase('failed');
    }
  };

  // Any new request from the machine while waiting means it is connected
  useEffect(() => {
    if (phase !== 'waiting') return undefined;
    const seen = status?.lastSeen ? Date.parse(status.lastSeen) : 0;
    if (seen >= startedAt.current) { setPhase('connected'); return undefined; }
    const t = setTimeout(() => setPhase('failed'), Math.max(0, WAIT_FOR_DEVICE_MS - (Date.now() - startedAt.current)));
    return () => clearTimeout(t);
  }, [phase, status?.lastSeen]);

  const poll = result?.pollIntervalSeconds;
  const hint = result?.reachable === false ? 'Machine off or different network' : SILENT_HINT;
  return (
    <div className="mt-4 rounded-lg border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm text-[var(--text)]">
          {heardAgo === null ? 'No request from the machine yet' : `Last heard ${heardAgo} s ago`}
          {poll ? <span className="text-xs text-[var(--text-3)]">{' '}(machine calls every ~{poll} s)</span> : null}
        </div>
        <Button size="sm" variant="secondary" onClick={run} disabled={!sn || phase === 'checking' || phase === 'waiting'}>
          {phase === 'checking' ? 'Checking...' : phase === 'waiting' ? 'Waiting for machine...' : 'Check connection'}
        </Button>
      </div>
      {result && phase !== 'idle' && (
        <p role="status" className="mt-2 text-xs text-[var(--text-3)]">
          Machine {result.ip || ''} is {result.reachable ? 'reachable on the network' : 'not reachable'}; last request {result.lastSeenSecondsAgo === null ? 'never' : `${result.lastSeenSecondsAgo} s ago`}.
        </p>
      )}
      {phase === 'waiting' && <p role="status" className="mt-1 text-xs text-[var(--text)]">Waiting up to 60 s for the machine's next request...</p>}
      {phase === 'connected' && <p role="status" className="mt-1 text-xs font-semibold text-[var(--success)]">Connected ✓</p>}
      {phase === 'failed' && <p role="alert" className="mt-1 text-xs font-semibold text-[var(--danger)]">{error || hint}</p>}
    </div>
  );
}

export function ConfigDevicesTab() {
  const { addDevice, admsDeviceStatus } = useApp();

  const [isDeviceModalOpen, setIsDeviceModalOpen] = useState(false);

  const [deviceName, setDeviceName] = useState('Attendance Device');
  const [deviceType, setDeviceType] = useState('ADMS Push');
  const [ipAddress, setIpAddress] = useState('');
  const [port, setPort] = useState(4370);
  const [timeoutSec, setTimeoutSec] = useState(5);
  const [validationError, setValidationError] = useState('');
  const [isTestingAndSaving, setIsTestingAndSaving] = useState(false);

  // Server-reported ADMS port and whether TCP access to terminals is allowed (default: disabled, push only)
  const [admsConfig, setAdmsConfig] = useState({ admsPort: 8888, tcpAutoSync: false, serverAddresses: [] });
  useEffect(() => {
    let cancelled = false;
    apiRequest('/devices/adms-config')
      .then((cfg) => { if (!cancelled && cfg) setAdmsConfig({ admsPort: cfg.admsPort || 8888, tcpAutoSync: Boolean(cfg.tcpAutoSync), serverAddresses: Array.isArray(cfg.serverAddresses) ? cfg.serverAddresses : [] }); })
      .catch(() => { /* keep safe defaults: ADMS port 8888, TCP disabled */ });
    return () => { cancelled = true; };
  }, []);
  const isPushType = /adms|push/i.test(deviceType);
  const tcpDisabled = !admsConfig.tcpAutoSync;

  const status = admsDeviceStatus?.status;
  const statusTone = status === 'Connected' ? 'success' : status === 'Connecting / Waiting' ? 'warning' : 'danger';
  const statusLabel = status === 'Connected' ? 'Connected' : status === 'Connecting / Waiting' ? 'Connecting / Waiting' : 'Disconnected';

  const handleAddDeviceSubmit = async (e) => {
    e.preventDefault();
    setValidationError('');

    if (!isPushType && tcpDisabled) {
      setValidationError('TCP access is disabled on the server (ADMS push mode). Choose the "ADMS Push" device type.');
      return;
    }

    // ADMS push devices connect to this server, so no IP is needed and no TCP test is performed
    if (isPushType) {
      setIsTestingAndSaving(true);
      try {
        await addDevice({
          deviceName: deviceName || 'Attendance Device',
          deviceType,
          ipAddress: ipAddress.trim(),
          port: Number(port) || 4370,
          status: 'Waiting for ADMS push'
        });
        setDeviceName('Attendance Device');
        setIpAddress('');
        setIsDeviceModalOpen(false);
      } catch (err) {
        setValidationError(`Failed to save device. ${err.message}`);
      } finally {
        setIsTestingAndSaving(false);
      }
      return;
    }

    const ipParts = ipAddress.trim().split('.');
    const isValidIp = ipAddress === 'localhost' || (ipParts.length === 4 && ipParts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255));
    if (!isValidIp) {
      setValidationError('Please enter a valid IPv4 address (e.g. 192.168.1.50).');
      return;
    }

    const pNum = Number(port);
    if (isNaN(pNum) || pNum < 1 || pNum > 65535) {
      setValidationError('Please enter a valid port range (1 - 65535).');
      return;
    }

    setIsTestingAndSaving(true);
    try {
      const testRes = await testDeviceConnectionDetailed({
        deviceName: deviceName || 'Attendance Device',
        deviceType,
        ipAddress: ipAddress.trim(),
        port: pNum
      });

      if (!testRes || !testRes.success) {
        const errMsg = testRes?.message || `Attendance Device IP (${ipAddress.trim()}) unreachable on local LAN.`;
        setValidationError(`Connection Test Failed — Device NOT saved to SQLite. ${errMsg}`);
        setIsTestingAndSaving(false);
        return;
      }

      await addDevice({
        deviceName: deviceName || 'Attendance Device',
        deviceType,
        ipAddress: ipAddress.trim(),
        port: pNum,
        status: testRes.status || 'Protocol Verified'
      });

      setDeviceName('Attendance Device');
      setIpAddress('');
      setIsDeviceModalOpen(false);
    } catch (err) {
      setValidationError(`Connection Test Failed — Device NOT saved to SQLite. ${err.message}`);
    } finally {
      setIsTestingAndSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card
        title="Attendance device connection"
        actions={<Badge tone={statusTone} dot>{statusLabel}</Badge>}
      >
        <div className="mb-4 flex items-center gap-3">
          <div className="kpi-icon"><Radio className="h-[18px] w-[18px]" /></div>
          <div className="min-w-0">
            <div className="truncate font-semibold text-[var(--text)]">{admsDeviceStatus?.deviceName || 'Attendance Device'}</div>
            <div className="font-mono text-xs text-[var(--text-3)]">SN: {admsDeviceStatus?.serialNumber || 'Detected on connect'}{admsDeviceStatus?.model ? ` · Model: ${admsDeviceStatus.model}` : ''}</div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Device IP"><span className="font-mono">{admsDeviceStatus?.ipAddress || '—'}</span></Stat>
          <Stat label="Protocol">ADMS (real-time push)</Stat>
          <Stat label="Server receiver port"><span className="font-mono">{admsConfig.admsPort}</span></Stat>
          <Stat label="Last seen">{admsDeviceStatus?.lastSeen ? formatDateTime(admsDeviceStatus.lastSeen) : 'Never'}</Stat>
          <Stat label="Users on device">{admsDeviceStatus?.userCount ?? '—'}</Stat>
          <Stat label="Transactions on device">{admsDeviceStatus?.transactionCount ?? '—'}</Stat>
        </div>
        <CheckConnection status={admsDeviceStatus} />
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-[var(--border)] p-3">
            <div className="text-xs text-[var(--text-3)]">Last ADMS communication</div>
            <div className="mt-1 truncate font-mono text-sm text-[var(--text)]">
              {admsDeviceStatus?.lastRequestType || 'Waiting for initial handshake from device'}
            </div>
            {admsDeviceStatus?.lastRequestAt && <div className="mt-0.5 text-xs text-[var(--text-3)]">{formatDateTime(admsDeviceStatus.lastRequestAt)}</div>}
          </div>
          <div className="rounded-lg border border-[var(--border)] p-3">
            <div className="text-xs text-[var(--text-3)]">Last real attendance punch</div>
            <div className="mt-1 text-sm text-[var(--text)]">
              {admsDeviceStatus?.lastPunch
                ? `${admsDeviceStatus.lastPunch.label} • ${formatLocalStamp(admsDeviceStatus.lastPunch.timestamp)}`
                : <span className="text-[var(--text-3)]">No physical punches received yet</span>}
            </div>
          </div>
        </div>
      </Card>

      {admsDeviceStatus?.sync && (admsDeviceStatus.sync.receiving || admsDeviceStatus.sync.receivedCount > 0) && (
        <Card title="Sync progress">
          <p className="text-sm text-[var(--text)]">
            {admsDeviceStatus.sync.receiving ? 'Receiving history' : 'History received'}: {admsDeviceStatus.sync.receivedCount} punches received
            {admsDeviceStatus.sync.latestTimestamp ? `, latest ${formatLocalStamp(admsDeviceStatus.sync.latestTimestamp)}` : ''}
          </p>
        </Card>
      )}

      <ImportUsersCard />


      <Card
        title="ADMS device setup"
        actions={<Button size="sm" icon={Plus} onClick={() => { setDeviceType('ADMS Push'); setIsDeviceModalOpen(true); }}>Register ADMS device</Button>}
      >
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="space-y-3">
            <ServerAddressBlock addresses={admsConfig.serverAddresses} port={admsConfig.admsPort} />
            <div className="flex gap-4 text-sm text-[var(--text-2)]">
              <span>Domain name: <strong className="text-[var(--text)]">OFF</strong></span>
              <span>HTTPS: <strong className="text-[var(--text)]">OFF</strong></span>
              <span>Live sync: <strong className="text-[var(--text)]">Real-time (SSE)</strong></span>
            </div>
            {tcpDisabled && (
              <p className="rounded-lg border border-[var(--warning)] bg-[var(--warning-soft)] p-3 text-xs text-[var(--warning)]">
                ADMS push mode: the server does not connect to the device over TCP, so Test Connection and Manual Sync are disabled. Punches arrive when the device pushes them.
              </p>
            )}
          </div>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-[var(--text-2)]">
            <li>On the device, open <strong className="text-[var(--text)]">Menu → Comm. → Cloud Server Setting</strong>.</li>
            <li>Enter the server address and port shown here; turn <strong className="text-[var(--text)]">Domain Name</strong> off.</li>
            <li>Make sure the device and this PC are on the same network and the firewall allows port {admsConfig.admsPort}.</li>
            <li>Click <strong className="text-[var(--text)]">Register ADMS device</strong> and save.</li>
            <li>Wait for the status above to turn <strong className="text-[var(--text)]">Connected</strong>, then punch to verify.</li>
          </ol>
        </div>
      </Card>

      <Modal
        isOpen={isDeviceModalOpen}
        onClose={() => setIsDeviceModalOpen(false)}
        title="Attendance device setup"
        footer={
          <>
            <Button variant="secondary" onClick={() => setIsDeviceModalOpen(false)}>Cancel</Button>
            <Button type="submit" form="device-form" loading={isTestingAndSaving}>
              {isTestingAndSaving ? (isPushType ? 'Saving...' : 'Testing connection...') : (isPushType ? 'Save device' : 'Save & test connection')}
            </Button>
          </>
        }
      >
        <form id="device-form" onSubmit={handleAddDeviceSubmit} className="space-y-4">
          {validationError && (
            <div className="flex items-center gap-2 rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">
              <XCircle className="h-4 w-4 shrink-0" />
              <span>{validationError}</span>
            </div>
          )}
          <div>
            <label className={labelCls}>Device name</label>
            <Input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} placeholder="Attendance Device" required />
          </div>
          <div>
            <label className={labelCls}>Device type</label>
            <Select value={isPushType ? 'ADMS Push' : deviceType} onChange={(e) => setDeviceType(e.target.value)}>
              <option value="ADMS Push">ADMS Push (device pushes to this server)</option>
              <option value="Attendance Device" disabled={tcpDisabled}>
                {tcpDisabled ? 'TCP Device (disabled on server)' : 'TCP Device (server polls device)'}
              </option>
            </Select>
            {isPushType && (
              <p className="mt-1 text-xs text-[var(--text-3)]">
                Tip: include the serial number (SN) in the device name, e.g. MB160 BJ9C190060012.
              </p>
            )}
          </div>
          {isPushType && <ServerAddressBlock addresses={admsConfig.serverAddresses} port={admsConfig.admsPort} />}
          <div className={isPushType ? '' : 'grid grid-cols-2 gap-4'}>
            <div>
              <label className={labelCls}>{isPushType ? 'Device IP (optional, for reference)' : 'LAN IP address'}</label>
              <Input className="font-mono" value={ipAddress} onChange={(e) => setIpAddress(e.target.value)} placeholder="192.168.1.50" required={!isPushType} />
            </div>
            {!isPushType && (
              <div>
                <label className={labelCls}>Port</label>
                <Input className="font-mono" type="number" value={port} onChange={(e) => setPort(e.target.value)} placeholder="4370" required />
              </div>
            )}
          </div>
          {!isPushType && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>Communication protocol</label>
                <Input disabled value="Local Office LAN" readOnly />
              </div>
              <div>
                <label className={labelCls}>Connection timeout (seconds)</label>
                <Input type="number" value={timeoutSec} onChange={(e) => setTimeoutSec(e.target.value)} min="1" max="60" />
              </div>
            </div>
          )}
        </form>
      </Modal>
    </div>
  );
}

