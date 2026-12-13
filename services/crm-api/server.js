'use strict';
// crm-api: a small sample of the Tidewater CRM API.
//
// It has no dependencies and keeps its data in memory. Its job in this repository
// is to give the Kubernetes manifests something real to run, with the probe,
// metrics and shutdown behaviour the platform design relies on.

const http = require('node:http');
const { randomUUID } = require('node:crypto');

const PORT = Number(process.env.PORT || 8080);
const SHUTDOWN_DELAY_MS = Number(process.env.SHUTDOWN_DELAY_MS || 10000);
const VERSION = process.env.APP_VERSION || 'dev';
const STAGES = ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'];

const accounts = [
  { id: 'acc-1', name: 'Brightwater Hydraulics', territory: 'north' },
  { id: 'acc-2', name: 'Kestrel Packaging', territory: 'south' },
  { id: 'acc-3', name: 'Oldfield Fasteners', territory: 'north' },
];
const deals = [
  { id: 'deal-1', accountId: 'acc-1', name: 'Pump line refit', amount: 84000, stage: 'proposal', version: 1 },
  { id: 'deal-2', accountId: 'acc-2', name: 'Annual consumables contract', amount: 132000, stage: 'qualified', version: 1 },
  { id: 'deal-3', accountId: 'acc-3', name: 'Stainless range trial', amount: 18500, stage: 'lead', version: 1 },
];
// Stand-in for the transactional outbox described in architecture/04.
const outbox = [];

let ready = false;
let shuttingDown = false;
const counters = new Map(); // "METHOD route status" -> count
let durationSum = 0;
let durationCount = 0;

function send(res, status, body, headers = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': status >= 400 ? 'application/problem+json' : 'application/json',
    'content-length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

function problem(res, status, title, detail) {
  send(res, status, { type: 'about:blank', title, status, detail });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(Object.assign(new Error('Request body is larger than 64 KB'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('Request body is not valid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function metricsText() {
  const lines = [
    '# HELP crm_http_requests_total HTTP requests by method, route and status.',
    '# TYPE crm_http_requests_total counter',
  ];
  for (const [key, count] of counters) {
    const [method, route, status] = key.split(' ');
    lines.push(`crm_http_requests_total{method="${method}",route="${route}",status="${status}"} ${count}`);
  }
  lines.push(
    '# HELP crm_http_request_duration_seconds Time spent handling requests.',
    '# TYPE crm_http_request_duration_seconds summary',
    `crm_http_request_duration_seconds_sum ${durationSum.toFixed(6)}`,
    `crm_http_request_duration_seconds_count ${durationCount}`,
    '# HELP crm_outbox_unpublished Outbox rows waiting to be published.',
    '# TYPE crm_outbox_unpublished gauge',
    `crm_outbox_unpublished ${outbox.length}`,
    '# HELP crm_build_info Build information.',
    '# TYPE crm_build_info gauge',
    `crm_build_info{version="${VERSION}"} 1`,
  );
  return lines.join('\n') + '\n';
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;

  if (path === '/healthz') return { route: '/healthz', run: () => send(res, 200, { status: 'ok' }) };
  if (path === '/readyz') {
    return {
      route: '/readyz',
      run: () => (ready ? send(res, 200, { status: 'ready' }) : problem(res, 503, 'Not ready', shuttingDown ? 'Shutting down' : 'Starting')),
    };
  }
  if (path === '/metrics') {
    return {
      route: '/metrics',
      run: () => {
        const text = metricsText();
        res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4', 'content-length': Buffer.byteLength(text) });
        res.end(text);
      },
    };
  }
  if (path === '/api/v1/accounts' && req.method === 'GET') {
    return { route: '/api/v1/accounts', run: () => send(res, 200, { items: accounts }) };
  }
  if (path === '/api/v1/deals' && req.method === 'GET') {
    return { route: '/api/v1/deals', run: () => send(res, 200, { items: deals }) };
  }
  if (path === '/api/v1/deals' && req.method === 'POST') {
    return {
      route: '/api/v1/deals',
      run: async () => {
        const body = await readJson(req);
        if (typeof body.name !== 'string' || !body.name.trim()) return problem(res, 422, 'Invalid deal', '"name" is required.');
        if (!accounts.some((a) => a.id === body.accountId)) return problem(res, 422, 'Invalid deal', '"accountId" must be an existing account.');
        const amount = Number(body.amount);
        if (!Number.isFinite(amount) || amount < 0) return problem(res, 422, 'Invalid deal', '"amount" must be a number of zero or more.');
        const deal = { id: `deal-${randomUUID()}`, accountId: body.accountId, name: body.name.trim(), amount, stage: 'lead', version: 1 };
        deals.push(deal);
        outbox.push({ id: randomUUID(), type: 'deal.created', aggregateId: deal.id });
        return send(res, 201, deal, { location: `/api/v1/deals/${deal.id}`, etag: `"${deal.version}"` });
      },
    };
  }
  const match = path.match(/^\/api\/v1\/deals\/([\w-]+)$/);
  if (match && (req.method === 'GET' || req.method === 'PATCH')) {
    return {
      route: '/api/v1/deals/{id}',
      run: async () => {
        const deal = deals.find((d) => d.id === match[1]);
        if (!deal) return problem(res, 404, 'Deal not found', `No deal has the id ${match[1]}.`);
        if (req.method === 'GET') return send(res, 200, deal, { etag: `"${deal.version}"` });

        // Optimistic concurrency: the caller may send the version it last read.
        const ifMatch = req.headers['if-match'];
        if (ifMatch && ifMatch !== `"${deal.version}"`) {
          return problem(res, 412, 'Deal was changed by someone else', 'Reload the deal and apply the change again.');
        }
        const body = await readJson(req);
        if (!STAGES.includes(body.stage)) return problem(res, 422, 'Invalid stage', `"stage" must be one of: ${STAGES.join(', ')}.`);
        const from = deal.stage;
        deal.stage = body.stage;
        deal.version += 1;
        outbox.push({ id: randomUUID(), type: 'deal.stage_changed', aggregateId: deal.id, from, to: deal.stage });
        return send(res, 200, deal, { etag: `"${deal.version}"` });
      },
    };
  }
  return { route: 'unmatched', run: () => problem(res, 404, 'Not found', `No route for ${req.method} ${path}.`) };
}

const server = http.createServer(async (req, res) => {
  const started = process.hrtime.bigint();
  let routeName = 'unmatched';
  try {
    const handler = await route(req, res);
    routeName = handler.route;
    await handler.run();
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(JSON.stringify({ level: 'error', msg: err.message, route: routeName }));
    if (!res.headersSent) problem(res, status, status === 500 ? 'Internal error' : err.message, status === 500 ? 'The request could not be completed.' : err.message);
  } finally {
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    durationSum += seconds;
    durationCount += 1;
    const key = `${req.method} ${routeName} ${res.statusCode}`;
    counters.set(key, (counters.get(key) || 0) + 1);
  }
});

// Stand-in for the outbox relay: a real one publishes to NATS JetStream.
const relay = setInterval(() => {
  while (outbox.length) {
    const event = outbox.shift();
    console.log(JSON.stringify({ level: 'info', msg: 'outbox event published', type: event.type, aggregateId: event.aggregateId }));
  }
}, 200);

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  ready = false; // fail readiness first so the gateway stops sending traffic
  console.log(JSON.stringify({ level: 'info', msg: 'shutdown started', signal, delayMs: SHUTDOWN_DELAY_MS }));
  setTimeout(() => {
    clearInterval(relay);
    server.close(() => {
      console.log(JSON.stringify({ level: 'info', msg: 'shutdown complete' }));
      process.exit(0);
    });
    server.closeIdleConnections();
  }, SHUTDOWN_DELAY_MS);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, () => {
  ready = true;
  console.log(JSON.stringify({ level: 'info', msg: 'crm-api listening', port: PORT, version: VERSION }));
});
