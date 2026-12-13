'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 18080;
const base = `http://127.0.0.1:${PORT}`;
let child;

before(async () => {
  child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), SHUTDOWN_DELAY_MS: '300' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${base}/readyz`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('crm-api did not become ready');
});

after(() => child.kill('SIGKILL'));

test('health, readiness and metrics respond', async () => {
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/readyz`)).status, 200);
  const metrics = await (await fetch(`${base}/metrics`)).text();
  assert.match(metrics, /crm_http_requests_total/);
});

test('moving a deal bumps its version and enforces If-Match', async () => {
  const first = await fetch(`${base}/api/v1/deals/deal-1`);
  const etag = first.headers.get('etag');
  const ok = await fetch(`${base}/api/v1/deals/deal-1`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': etag },
    body: JSON.stringify({ stage: 'negotiation' }),
  });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).stage, 'negotiation');

  const stale = await fetch(`${base}/api/v1/deals/deal-1`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'if-match': etag },
    body: JSON.stringify({ stage: 'won' }),
  });
  assert.equal(stale.status, 412);
});

test('invalid input is rejected with problem details', async () => {
  const res = await fetch(`${base}/api/v1/deals`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '', accountId: 'acc-1', amount: 10 }),
  });
  assert.equal(res.status, 422);
  assert.match(res.headers.get('content-type'), /problem\+json/);
});

test('creating a deal returns 201 with a location', async () => {
  const res = await fetch(`${base}/api/v1/deals`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Valve spares', accountId: 'acc-2', amount: 9200 }),
  });
  assert.equal(res.status, 201);
  assert.match(res.headers.get('location'), /^\/api\/v1\/deals\/deal-/);
});

test('SIGTERM fails readiness before the process exits', async () => {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await fetch(`${base}/readyz`)).status, 503);
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 0);
});
