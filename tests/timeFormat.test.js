import './helpers.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { db, ensureMigrations } = await import('../server/db.js');
const { default: configurationRoutes } = await import('../features/configuration/backend/configurationRoutes.js');

let server, base;
before(async () => {
  ensureMigrations();
  const app = express();
  app.use(express.json());
  app.use('/api/configurations', configurationRoutes);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

const put = (body) => fetch(`${base}/api/configurations`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('migration 21 adds configurations.time_format defaulting to 12h', async () => {
  assert.ok(db.prepare('SELECT 1 FROM schema_migrations WHERE version = 21').get());
  const cfg = await (await fetch(`${base}/api/configurations`)).json();
  assert.equal(cfg.time_format, '12h');
});

test('time_format can be set to 24h, persists, and rejects other values', async () => {
  let res = await put({ time_format: '24h' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).time_format, '24h');
  assert.equal((await (await fetch(`${base}/api/configurations`)).json()).time_format, '24h');
  // unrelated saves keep it
  res = await put({ company_name: 'Acme' });
  assert.equal((await res.json()).time_format, '24h');
  res = await put({ time_format: '13h' });
  assert.equal(res.status, 400);
  res = await put({ time_format: '12h' });
  assert.equal((await res.json()).time_format, '12h');
});
