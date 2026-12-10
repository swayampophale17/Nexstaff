import assert from 'node:assert/strict';
import {
  buildServerAddresses, getServerAddresses, adapterType, resetServerAddressCache
} from '../../server/serverAddresses.js';

const v4 = (address, internal = false) => [{ family: 'IPv4', address, internal }];
const ifaces = {
  'VirtualBox Host-Only Network': v4('192.168.100.1'),
  'Ethernet 2': v4('192.168.56.1'),
  'vEthernet (Default Switch)': v4('172.20.0.1'),
  'Wi-Fi': v4('192.168.4.20'),
  Ethernet: [...v4('192.168.4.15'), { family: 'IPv6', address: 'fe80::1', internal: false }],
  'Loopback Pseudo-Interface 1': v4('127.0.0.1', true),
  'Local Area Connection* 3': v4('169.254.1.2')
};

// No active info: best guess, Ethernet first, virtual adapters filtered
const guess = buildServerAddresses(ifaces);
assert.deepEqual(guess.map((a) => a.address), ['192.168.4.15', '192.168.4.20']);
assert.equal(guess[0].reason, 'Best guess (Ethernet)');
assert.equal(guess[1].recommended, false);

// Active adapter wins over ranking
const act = buildServerAddresses(ifaces, { address: '192.168.4.20' });
assert.equal(act[0].address, '192.168.4.20');
assert.equal(act[0].reason, 'Active connection (Wi-Fi)');
assert.equal(act[1].recommended, false);
// Active address on a virtual adapter is ignored
assert.equal(buildServerAddresses(ifaces, { address: '192.168.56.1' })[0].address, '192.168.4.15');
assert.deepEqual(buildServerAddresses({}), []);
assert.equal(buildServerAddresses({ 'Office LAN': v4('192.168.56.9') }).length, 1);

// type labelling
assert.equal(adapterType('Foo', 'Native 802.11'), 'Wi-Fi');
assert.equal(adapterType('Foo', '802.3'), 'Ethernet');
assert.equal(adapterType('Wi-Fi', '802.3'), 'Wi-Fi');
assert.equal(adapterType('Wi-Fi', ''), 'Wi-Fi');
assert.equal(adapterType('Foo', ''), '');

const ps = (v) => {
  let calls = 0;
  const f = async () => { calls++; if (v instanceof Error) throw v; return v; };
  f.calls = () => calls;
  return f;
};
const info = { routeAddress: '192.168.4.15', adapters: [{ name: 'Wi-Fi', media: 'Native 802.11' }, { name: 'Ethernet', media: '802.3' }] };

// UDP path wins, media types applied
resetServerAddressCache();
let r = await getServerAddresses({ interfaces: ifaces, udp: async () => '192.168.4.20', ps: ps(info) });
assert.equal(r[0].address, '192.168.4.20');
assert.equal(r[0].reason, 'Active connection (Wi-Fi)');

// UDP fails -> PowerShell route address
resetServerAddressCache();
r = await getServerAddresses({ interfaces: ifaces, udp: async () => null, ps: ps(info) });
assert.equal(r[0].address, '192.168.4.15');
assert.equal(r[0].reason, 'Active connection (Ethernet)');

// UDP throws and PowerShell fails -> ranked best guess
resetServerAddressCache();
r = await getServerAddresses({ interfaces: ifaces, udp: async () => { throw new Error('x'); }, ps: ps(new Error('boom')) });
assert.equal(r[0].reason, 'Best guess (Ethernet)');

// PowerShell returns null but UDP works -> name-based labels
resetServerAddressCache();
r = await getServerAddresses({ interfaces: ifaces, udp: async () => '192.168.4.20', ps: ps(null) });
assert.equal(r[0].reason, 'Active connection (Wi-Fi)');

// 60 s cache of the PowerShell result
resetServerAddressCache();
const p = ps(info);
await getServerAddresses({ interfaces: ifaces, udp: async () => null, ps: p, now: 1000 });
await getServerAddresses({ interfaces: ifaces, udp: async () => null, ps: p, now: 30000 });
assert.equal(p.calls(), 1);
await getServerAddresses({ interfaces: ifaces, udp: async () => null, ps: p, now: 62000 });
assert.equal(p.calls(), 2);
