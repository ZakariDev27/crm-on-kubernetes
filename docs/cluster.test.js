'use strict';
// Scenario checks for the cluster simulation. Run with: node docs/cluster.test.js
const assert = require('node:assert/strict');
const { create } = require('./cluster.js');

function run(sim, ticks, each) {
  for (let i = 0; i < ticks; i++) { sim.tick(); if (each) each(sim.state()); }
}
function zoneCounts(sim, wl) {
  const counts = { a: 0, b: 0, c: 0 };
  sim.running(wl).forEach((p) => { counts[p.zone] += 1; });
  return counts;
}
const checks = [];
function check(name, fn) { checks.push([name, fn]); }

check('starts healthy and spread across zones', () => {
  const sim = create();
  run(sim, 5);
  assert.deepEqual(zoneCounts(sim, 'api'), { a: 2, b: 2, c: 2 });
  assert.equal(sim.state().metrics.slo, 'ok');
});

check('a load spike scales the API out, then back in', () => {
  const sim = create();
  sim.setSpike(true);
  let worstErrors = 0;
  run(sim, 40, (s) => { worstErrors = Math.max(worstErrors, s.metrics.errors); });
  assert.ok(sim.running('api').length >= 18, `expected at least 18 API pods, got ${sim.running('api').length}`);
  assert.equal(sim.state().metrics.slo, 'ok');
  assert.ok(worstErrors < 5, `error rate peaked at ${worstErrors.toFixed(1)}%`);
  sim.setSpike(false);
  run(sim, 120);
  assert.equal(sim.state().desired.api, 6);
  assert.equal(sim.state().nodes.length, 6, 'autoscaled nodes are removed');
});

check('losing zone a fails the database over and reschedules pods', () => {
  const sim = create();
  run(sim, 3);
  assert.ok(sim.failZone('a'));
  assert.equal(sim.state().db.state, 'failover');
  const trace = sim.request({ method: 'PATCH', path: '/api/v1/deals/x', write: true });
  assert.equal(trace.status, 'retrying');
  run(sim, 12);
  assert.equal(sim.state().db.state, 'ok');
  assert.equal(sim.state().db.primary, 'b');
  assert.equal(trace.status, 200, 'the queued write is applied after failover');
  assert.equal(sim.running('api').length, 6);
  assert.equal(zoneCounts(sim, 'api').a, 0);
  assert.ok(sim.brokerUp(), 'NATS keeps quorum with two of three');
  assert.equal(sim.failZone('b'), false, 'a second zone cannot be failed');
  sim.restoreZone('a');
  run(sim, 60);
  assert.deepEqual(zoneCounts(sim, 'api'), { a: 2, b: 2, c: 2 });
  assert.equal(sim.running('nats').length, 3);
  assert.ok(sim.state().db.standby);
});

check('a rolling update never drops below the desired ready count', () => {
  const sim = create();
  run(sim, 3);
  const to = sim.deploy();
  let minReady = Infinity;
  run(sim, 40, () => { minReady = Math.min(minReady, sim.running('api').length); });
  assert.ok(minReady >= 6, `ready pods dipped to ${minReady}`);
  assert.equal(sim.state().rollout, null);
  assert.ok(sim.running('api').every((p) => p.version === to));
});

check('a broker outage parks events in the outbox and loses none', () => {
  const sim = create();
  run(sim, 3);
  let done = false;
  sim.brokerOutage();
  const trace = sim.request({ method: 'PATCH', path: '/api/v1/deals/x', write: true, job: 'lead-score', onJobDone: () => { done = true; } });
  assert.equal(trace.status, 200, 'the user request still succeeds');
  run(sim, 5);
  assert.ok(sim.state().outbox > 0);
  assert.equal(done, false);
  run(sim, 30);
  assert.ok(sim.brokerUp());
  assert.equal(Math.round(sim.state().outbox), 0);
  assert.equal(done, true, 'the job runs once the broker is back');
});

check('a killed pod is replaced', () => {
  const sim = create();
  run(sim, 3);
  sim.killPod();
  assert.equal(sim.running('api').length, 5);
  run(sim, 6);
  assert.equal(sim.running('api').length, 6);
});

check('a zone failure during a spike recovers with node autoscaling', () => {
  const sim = create();
  sim.setSpike(true);
  run(sim, 30);
  sim.failZone('c');
  run(sim, 50);
  assert.equal(sim.state().metrics.slo, 'ok');
  assert.ok(sim.state().nodes.filter((n) => n.ready).length > 4);
});

let failed = 0;
for (const [name, fn] of checks) {
  try { fn(); console.log('ok   ' + name); }
  catch (err) { failed += 1; console.log('FAIL ' + name + '\n     ' + err.message); }
}
process.exit(failed ? 1 : 0);
