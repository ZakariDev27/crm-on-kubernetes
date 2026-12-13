/*
 * cluster.js: a small simulation of the platform described in architecture/.
 *
 * It models three zones of nodes, five workloads, a managed PostgreSQL pair and
 * the outbox and queue between the API and the workers. One tick is one second
 * of wall-clock time and stands for roughly ten seconds of real cluster time.
 *
 * It has no DOM dependencies, so the same file runs in the page and under Node
 * (see cluster.test.js).
 */
(function (root) {
  'use strict';

  var ZONES = ['a', 'b', 'c'];
  var NODE_CAPACITY = 8;      // pods per node
  var MAX_NODES_PER_ZONE = 4;
  var BASE_RPS = 60;
  var RPS_PER_POD = 25;       // requests per second at 100% of the CPU request
  var BURST_PER_POD = 40;     // what a pod can serve before it sheds load
  var JOBS_PER_WORKER = 4;    // jobs per tick
  var HISTORY = 60;

  var SPEC = {
    gateway: { name: 'gateway', min: 3, max: 3, startTicks: 2, interactive: true },
    web: { name: 'crm-web', min: 3, max: 3, startTicks: 2, interactive: true },
    api: { name: 'crm-api', min: 6, max: 24, startTicks: 3, interactive: true },
    worker: { name: 'crm-worker', min: 2, max: 12, startTicks: 3, interactive: false },
    nats: { name: 'nats', min: 3, max: 3, startTicks: 3, interactive: true, pinned: true },
  };
  var WORKLOADS = Object.keys(SPEC);

  function create(options) {
    options = options || {};
    var seed = options.seed || 20261213;
    function rand() { // mulberry32: deterministic, so tests are repeatable
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    function pick(list) { return list[Math.floor(rand() * list.length)]; }
    function suffix(n) {
      var chars = 'bcdfghjklmnpqrstvwxz2456789', out = '';
      for (var i = 0; i < n; i++) out += chars[Math.floor(rand() * chars.length)];
      return out;
    }
    function hashOf(version) {
      var h = 2166136261;
      for (var i = 0; i < version.length; i++) { h ^= version.charCodeAt(i); h = Math.imul(h, 16777619); }
      return ('00000000' + (h >>> 0).toString(16)).slice(-8).replace(/[01aeiou]/g, 'c').slice(0, 7);
    }

    var listeners = {};
    var s;

    function on(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }
    function emit(type, payload) { (listeners[type] || []).forEach(function (fn) { fn(payload); }); }
    function log(source, message, level) {
      s.events.unshift({ t: s.t, source: source, message: message, level: level || 'info' });
      if (s.events.length > 80) s.events.length = 80;
    }

    // ---- pods and nodes -------------------------------------------------

    function alive(wl) {
      return s.pods.filter(function (p) {
        return p.wl === wl && (p.phase === 'Pending' || p.phase === 'Starting' || p.phase === 'Running');
      });
    }
    function running(wl) {
      return s.pods.filter(function (p) { return p.wl === wl && p.phase === 'Running'; });
    }
    function podsOnNode(nodeId) {
      return s.pods.filter(function (p) { return p.node === nodeId && p.phase !== 'Pending'; });
    }
    function readyNodes(zone) {
      return s.nodes.filter(function (n) { return n.ready && (!zone || n.zone === zone); });
    }
    function upZones() { return ZONES.filter(function (z) { return s.zones[z].up; }); }

    function newPod(wl, version, ordinal) {
      var spec = SPEC[wl];
      var name = spec.pinned ? spec.name + '-' + ordinal : spec.name + '-' + hashOf(wl + version) + '-' + suffix(5);
      var pod = { id: name, wl: wl, version: version, phase: 'Pending', node: null, zone: null, since: s.t };
      if (spec.pinned) { pod.ordinal = ordinal; pod.homeZone = ZONES[ordinal]; }
      s.pods.push(pod);
      return pod;
    }

    function place(pod, node) {
      pod.node = node.id;
      pod.zone = node.zone;
      pod.phase = 'Starting';
      pod.readyAt = s.t + SPEC[pod.wl].startTicks;
      pod.reason = null;
    }

    function bestNode(pod, zone) {
      var candidates = readyNodes(zone).filter(function (n) { return podsOnNode(n.id).length < NODE_CAPACITY; });
      if (!candidates.length) return null;
      candidates.sort(function (x, y) {
        var sameX = podsOnNode(x.id).filter(function (p) { return p.wl === pod.wl; }).length;
        var sameY = podsOnNode(y.id).filter(function (p) { return p.wl === pod.wl; }).length;
        return sameX - sameY || podsOnNode(x.id).length - podsOnNode(y.id).length;
      });
      return candidates[0];
    }

    function schedule(pod) {
      var spec = SPEC[pod.wl];
      // A pinned pod owns a zonal volume, so it can only run in its home zone.
      if (spec.pinned) {
        if (!s.zones[pod.homeZone].up) { pod.reason = 'volume is in zone ' + pod.homeZone; return false; }
        var home = bestNode(pod, pod.homeZone);
        if (home) { place(pod, home); return true; }
        pod.reason = 'no capacity in zone ' + pod.homeZone;
        return false;
      }
      // Topology spread: prefer the zone that has the fewest pods of this workload.
      var zones = upZones().slice().sort(function (x, y) {
        function count(z) { return s.pods.filter(function (p) { return p.wl === pod.wl && p.zone === z && p.phase !== 'Pending'; }).length; }
        return count(x) - count(y);
      });
      for (var i = 0; i < zones.length; i++) {
        var node = bestNode(pod, zones[i]);
        if (node) { place(pod, node); return true; }
      }
      // No room. Interactive pods preempt a batch pod; batch pods wait.
      if (spec.interactive) {
        var victim = s.pods.find(function (p) { return p.wl === 'worker' && p.phase === 'Running' && s.zones[p.zone].up; });
        if (victim) {
          var freed = s.nodes.find(function (n) { return n.id === victim.node; });
          log('scheduler', 'Preempted ' + victim.id + ' (crm-batch) to place ' + pod.id + ' (crm-interactive)', 'warn');
          remove(victim);
          place(pod, freed);
          return true;
        }
      }
      pod.reason = 'no node has capacity';
      return false;
    }

    function remove(pod) {
      var i = s.pods.indexOf(pod);
      if (i >= 0) s.pods.splice(i, 1);
    }

    function terminate(pod) {
      if (pod.phase === 'Pending') { remove(pod); return; }
      pod.phase = 'Terminating';
      pod.goneAt = s.t + 2;
    }

    function addNode(zone, bootTicks) {
      var n = 1;
      while (s.nodes.some(function (x) { return x.id === 'app-' + zone + '-' + n; })) n++;
      var node = { id: 'app-' + zone + '-' + n, zone: zone, ready: !bootTicks, bootAt: bootTicks ? s.t + bootTicks : null };
      s.nodes.push(node);
      return node;
    }

    // ---- reconcile loops ------------------------------------------------

    function surplusOrder(pods) {
      // Remove not-yet-useful pods first, then thin out the fullest zone.
      var rank = { Pending: 0, Starting: 1, Running: 2 };
      return pods.slice().sort(function (x, y) {
        if (rank[x.phase] !== rank[y.phase]) return rank[x.phase] - rank[y.phase];
        function zoneCount(p) { return pods.filter(function (q) { return q.zone === p.zone; }).length; }
        return zoneCount(y) - zoneCount(x) || y.since - x.since;
      });
    }

    function reconcile(wl) {
      var spec = SPEC[wl];
      var desired = s.desired[wl];
      var pods = alive(wl);

      if (spec.pinned) {
        for (var ord = 0; ord < desired; ord++) {
          if (!pods.some(function (p) { return p.ordinal === ord; }) &&
              !s.pods.some(function (p) { return p.wl === wl && p.ordinal === ord; })) {
            newPod(wl, s.version, ord);
          }
        }
        return;
      }

      if (wl === 'api' && s.rollout) { reconcileRollout(desired, pods); return; }

      for (var i = pods.length; i < desired; i++) newPod(wl, wl === 'api' ? s.version : s.workerVersion);
      if (pods.length > desired) surplusOrder(pods).slice(0, pods.length - desired).forEach(terminate);
    }

    function reconcileRollout(desired, pods) {
      var to = s.rollout.to;
      var surge = Math.ceil(desired * 0.25);
      var fresh = pods.filter(function (p) { return p.version === to; });
      var old = pods.filter(function (p) { return p.version !== to; });
      var readyCount = pods.filter(function (p) { return p.phase === 'Running'; }).length;

      // maxSurge: at most `surge` pods above the desired count.
      var room = Math.min(desired + surge - pods.length, desired - fresh.length);
      for (var i = 0; i < room; i++) newPod('api', to);

      // maxUnavailable 0: only remove an old pod while ready pods exceed desired.
      var spare = readyCount - desired;
      var oldRunning = old.filter(function (p) { return p.phase === 'Running'; });
      old.filter(function (p) { return p.phase !== 'Running'; }).forEach(function (p) {
        if (fresh.length >= desired) terminate(p);
      });
      for (var j = 0; j < spare && j < oldRunning.length; j++) terminate(oldRunning[j]);

      if (!old.length && fresh.filter(function (p) { return p.phase === 'Running'; }).length >= desired) {
        log('deployment/crm-api', 'Rollout complete: ' + desired + ' pods on ' + to + ', zero requests dropped', 'ok');
        s.version = to;
        s.rollout = null;
      }
    }

    function autoscaleApi() {
      var ready = running('api').length;
      if (!ready) return;
      var current = s.desired.api;
      var cpu = s.metrics.cpu;
      var raw = Math.max(SPEC.api.min, Math.min(SPEC.api.max, Math.ceil(ready * cpu / 60)));
      s.hpaWindow.push(raw);
      if (s.hpaWindow.length > 12) s.hpaWindow.shift();   // stands in for the 5-minute window

      if (raw > current) {
        var next = Math.min(raw, current * 2);            // may double per step
        s.desired.api = next;
        log('hpa/crm-api', 'Scaled up ' + current + ' to ' + next + ': CPU at ' + Math.round(cpu) + '% of request, target 60%');
      } else {
        var stable = Math.max.apply(null, s.hpaWindow);
        if (stable < current && s.t - s.lastScaleDown >= 6) {
          var down = Math.max(stable, Math.ceil(current * 0.75));
          s.desired.api = down;
          s.lastScaleDown = s.t;
          log('hpa/crm-api', 'Scaled down ' + current + ' to ' + down + ' after the stabilisation window');
        }
      }
    }

    function autoscaleWorkers() {
      var current = s.desired.worker;
      var want = Math.max(SPEC.worker.min, Math.min(SPEC.worker.max, Math.ceil(s.queue / 20)));
      if (want > current) {
        s.desired.worker = want;
        s.workerIdleSince = null;
        log('keda/crm-worker', 'Scaled up ' + current + ' to ' + want + ': ' + Math.round(s.queue) + ' messages pending, 20 per replica');
      } else if (want < current) {
        if (s.workerIdleSince === null) s.workerIdleSince = s.t;
        if (s.t - s.workerIdleSince >= 15) {
          s.desired.worker = want;
          s.workerIdleSince = null;
          log('keda/crm-worker', 'Scaled down ' + current + ' to ' + want + ' after the cooldown period');
        }
      } else {
        s.workerIdleSince = null;
      }
    }

    function autoscaleNodes() {
      var waiting = s.pods.filter(function (p) {
        return p.phase === 'Pending' && !SPEC[p.wl].pinned && s.t - p.since >= 2;
      });
      if (!waiting.length || s.nodes.some(function (n) { return n.bootAt; })) return;
      var zones = upZones().filter(function (z) {
        return s.nodes.filter(function (n) { return n.zone === z; }).length < MAX_NODES_PER_ZONE;
      }).sort(function (x, y) {
        function count(z) { return s.nodes.filter(function (n) { return n.zone === z; }).length; }
        return count(x) - count(y);
      });
      if (!zones.length) return;
      var node = addNode(zones[0], 5);
      log('node-autoscaler', waiting.length + ' pod(s) unschedulable. Adding node ' + node.id, 'warn');
    }

    function removeIdleNodes() {
      // Scale-in: drop an autoscaled node once it is empty.
      s.nodes.slice().forEach(function (n) {
        var base = /-[12]$/.test(n.id);
        if (!base && n.ready && !podsOnNode(n.id).length) {
          n.emptyFor = (n.emptyFor || 0) + 1;
          if (n.emptyFor >= 10) {
            s.nodes.splice(s.nodes.indexOf(n), 1);
            log('node-autoscaler', 'Removed idle node ' + n.id);
          }
        } else {
          n.emptyFor = 0;
        }
      });
    }

    // ---- data services --------------------------------------------------

    function brokerUp() { return running('nats').length >= 2; } // quorum of three

    function stepDatabase() {
      var db = s.db;
      if (db.state === 'failover' && s.t >= db.until) {
        db.primary = db.standby;
        db.standby = null;
        db.state = 'ok';
        db.rebuildAt = s.t + 12;
        log('postgresql', 'Standby promoted. Primary is now in zone ' + db.primary + '. Writes resume', 'ok');
      }
      if (db.state === 'ok' && !db.standby && db.rebuildAt && s.t >= db.rebuildAt) {
        var zone = upZones().filter(function (z) { return z !== db.primary; })[0];
        if (zone) {
          db.standby = zone;
          db.rebuildAt = null;
          log('postgresql', 'New synchronous standby ready in zone ' + zone);
        }
      }
    }

    function stepQueue() {
      var up = brokerUp();
      if (up !== s.brokerWasUp) {
        if (up) log('outbox-relay', 'Broker is back. Draining ' + Math.round(s.outbox) + ' event(s) from the outbox', 'ok');
        else log('nats', 'Quorum lost. Events will wait in the PostgreSQL outbox', 'crit');
        s.brokerWasUp = up;
      }
      var arrivals = s.metrics.rps * 0.05;
      s.outbox += arrivals;
      if (up) { s.queue += s.outbox; s.outbox = 0; }
      var capacity = running('worker').length * JOBS_PER_WORKER;
      s.queue = Math.max(0, s.queue - capacity);

      // Jobs raised by actions in the CRM, tracked one by one.
      s.jobs.slice().forEach(function (job) {
        if (job.state === 'outbox' && up) { job.state = 'queued'; job.queuedAt = s.t; }
        var workers = running('worker');
        if (job.state === 'queued' && workers.length) {
          var wait = 1 + Math.floor(s.queue / Math.max(1, capacity));
          if (s.t - job.queuedAt >= wait) {
            var worker = pick(workers);
            job.state = 'done';
            s.jobs.splice(s.jobs.indexOf(job), 1);
            job.trace.async = { state: 'done', worker: worker.id, zone: worker.zone, waitedTicks: s.t - job.createdAt };
            emit('trace', job.trace);
            if (job.onDone) job.onDone(worker);
          }
        } else if (job.state === 'outbox' && job.trace.async.state !== 'outbox') {
          job.trace.async = { state: 'outbox' };
          emit('trace', job.trace);
        }
      });
    }

    function stepPendingWrites() {
      if (!s.pendingWrites.length) return;
      if (s.db.state !== 'ok' || !running('api').length || !running('gateway').length) return;
      var pending = s.pendingWrites;
      s.pendingWrites = [];
      pending.forEach(function (p) {
        var retries = Math.max(1, Math.round((s.t - p.since) / 2));
        completeRequest(p.trace, p.options, retries);
      });
    }

    // ---- metrics --------------------------------------------------------

    function stepMetrics() {
      var m = s.metrics;
      s.load += (s.loadTarget - s.load) * 0.3;
      var noise = 1 + (rand() - 0.5) * 0.08;
      m.rps = BASE_RPS * s.load * noise;

      var ready = running('api').length;
      var gateways = running('gateway').length;
      m.apiReady = ready;
      m.apiDesired = s.desired.api;
      m.workersReady = running('worker').length;
      m.nodesReady = readyNodes().length;

      if (!ready || !gateways) {
        m.cpu = 0; m.p95 = 0; m.errors = 100;
      } else {
        m.cpu = Math.min(250, m.rps / (ready * RPS_PER_POD) * 100);
        var u = m.rps / (ready * BURST_PER_POD);
        m.p95 = 90 + 80 * Math.min(u, 0.6) + (u > 0.6 ? Math.pow(u - 0.6, 2) * 2500 : 0);
        m.p95 = Math.min(2400, m.p95) * (1 + (rand() - 0.5) * 0.06);
        m.errors = u > 1 ? (1 - 1 / u) * 100 : 0;
        if (s.db.state !== 'ok') { m.errors += 15; m.p95 *= 1.3; } // the write share of traffic
        if (s.blip) { m.errors += s.blip; s.blip = 0; }
      }
      m.queue = s.queue;
      m.outbox = s.outbox;
      m.slo = m.errors < 0.1 && m.p95 < 400 ? 'ok' : (m.errors >= 5 || m.p95 >= 1000 ? 'crit' : 'warn');

      ['rps', 'p95', 'errors', 'apiReady', 'queue'].forEach(function (key) {
        s.history[key].push(m[key]);
        if (s.history[key].length > HISTORY) s.history[key].shift();
      });
    }

    // ---- the tick -------------------------------------------------------

    function tick() {
      s.t += 1;

      s.nodes.forEach(function (n) {
        if (n.bootAt && s.t >= n.bootAt) {
          n.bootAt = null; n.ready = true;
          log('node/' + n.id, 'Node is Ready');
        }
      });

      stepDatabase();

      if (s.t % 2 === 0) autoscaleApi();
      if (s.t % 3 === 0) autoscaleWorkers();

      WORKLOADS.forEach(reconcile);
      s.pods.filter(function (p) { return p.phase === 'Pending'; }).forEach(schedule);
      autoscaleNodes();
      removeIdleNodes();

      s.pods.slice().forEach(function (p) {
        if (p.phase === 'Starting' && s.t >= p.readyAt) p.phase = 'Running';
        if (p.phase === 'CrashLoop' && s.t >= p.recoverAt) { p.phase = 'Starting'; p.readyAt = s.t + 2; }
        if (p.phase === 'Terminating' && s.t >= p.goneAt) remove(p);
      });

      stepMetrics();
      stepQueue();
      stepPendingWrites();
      emit('tick', s);
    }

    // ---- scenarios ------------------------------------------------------

    function failZone(zone) {
      if (!s.zones[zone].up || upZones().length < ZONES.length) return false;
      s.zones[zone].up = false;
      var lost = s.pods.filter(function (p) { return p.zone === zone && p.phase !== 'Pending'; });
      var lostApi = lost.filter(function (p) { return p.wl === 'api' && p.phase === 'Running'; }).length;
      var apiBefore = running('api').length;
      s.nodes.forEach(function (n) { if (n.zone === zone) { n.ready = false; n.bootAt = null; } });
      log('zone/' + zone, 'Zone ' + zone + ' is unreachable. ' + lost.length + ' pods lost with it', 'crit');
      lost.forEach(function (p) {
        if (SPEC[p.wl].pinned) { p.phase = 'Pending'; p.node = null; p.zone = null; p.since = s.t; p.reason = 'volume is in zone ' + zone; }
        else remove(p);
      });
      // Requests in flight on the lost pods fail once and are retried.
      if (apiBefore) s.blip = Math.min(6, lostApi / apiBefore * 8);
      log('load-balancer', 'Health checks failed for zone ' + zone + '. Traffic shifted to the other two zones', 'warn');

      var db = s.db;
      if (db.primary === zone && db.state === 'ok') {
        db.state = 'failover';
        db.until = s.t + 8;
        log('postgresql', 'Primary in zone ' + zone + ' is unreachable. Promoting the standby in zone ' + db.standby, 'crit');
      } else if (db.standby === zone) {
        db.standby = null;
        db.rebuildAt = s.t + 12;
        log('postgresql', 'Standby in zone ' + zone + ' lost. Primary unaffected; a new standby is being built', 'warn');
      }
      return true;
    }

    function restoreZone(zone) {
      if (s.zones[zone].up) return false;
      s.zones[zone].up = true;
      s.nodes.forEach(function (n) { if (n.zone === zone) { n.ready = false; n.bootAt = s.t + 3; } });
      log('zone/' + zone, 'Zone ' + zone + ' is back. Nodes are rejoining', 'ok');
      s.rebalanceAt = s.t + 8;
      return true;
    }

    function rebalance() {
      // Stand-in for the descheduler: move one pod at a time back toward an even
      // spread. Returns true while there is more to do.
      var more = false;
      ['api', 'web', 'gateway', 'worker'].forEach(function (wl) {
        var pods = running(wl);
        if (alive(wl).length !== pods.length) { more = true; return; } // still settling
        var counts = {};
        upZones().forEach(function (z) { counts[z] = 0; });
        pods.forEach(function (p) { counts[p.zone] += 1; });
        var zones = Object.keys(counts).sort(function (x, y) { return counts[y] - counts[x]; });
        var most = zones[0], least = zones[zones.length - 1];
        if (counts[most] - counts[least] > 1) {
          terminate(pods.find(function (p) { return p.zone === most; }));
          more = true;
        }
      });
      return more;
    }

    function killPod() {
      var pods = running('api');
      if (!pods.length) return null;
      var pod = pick(pods);
      remove(pod);
      s.blip = Math.max(s.blip, 0.4);
      log('pod/' + pod.id, 'Container exited with code 137. ReplicaSet is creating a replacement', 'warn');
      return pod;
    }

    function setSpike(on) {
      s.spike = !!on;
      s.loadTarget = on ? 5 : 1;
      log('traffic', on ? 'Month-end close: load is climbing to five times normal' : 'Load is returning to normal');
    }

    function deploy() {
      if (s.rollout) return null;
      var parts = s.version.split('.').map(Number);
      var to = parts[0] + '.' + parts[1] + '.' + (parts[2] + 1);
      s.rollout = { from: s.version, to: to };
      log('argocd', 'Synced crm-prod to ' + hashOf(to).slice(0, 7) + ': image crm-api:' + to);
      log('deployment/crm-api', 'Rolling update started. maxSurge 25%, maxUnavailable 0');
      return to;
    }

    function brokerOutage() {
      var pods = running('nats');
      if (pods.length < 2) return false;
      pods.slice(0, 2).forEach(function (p) { p.phase = 'CrashLoop'; p.recoverAt = s.t + 10; });
      return true;
    }

    // ---- requests raised by the CRM ---------------------------------------

    function request(options) {
      var trace = {
        id: ++s.traceSeq,
        method: options.method,
        path: options.path,
        label: options.label || '',
        write: !!options.write,
        status: null,
        hops: [],
        async: options.job ? { state: 'pending' } : null,
        note: '',
        startedAt: s.t,
      };
      var gateways = running('gateway');
      var apis = running('api');
      if (!gateways.length || !apis.length || (options.write && s.db.state !== 'ok')) {
        trace.status = options.write ? 'retrying' : 503;
        trace.note = !gateways.length || !apis.length
          ? 'No ready ' + (!gateways.length ? 'gateway' : 'crm-api') + ' pods.'
          : 'PostgreSQL is failing over. The client retries with the same Idempotency-Key, so the write is applied once.';
        if (options.write) s.pendingWrites.push({ trace: trace, options: options, since: s.t });
        emit('trace', trace);
        return trace;
      }
      completeRequest(trace, options, 0);
      return trace;
    }

    function completeRequest(trace, options, retries) {
      var gateway = pick(running('gateway'));
      var api = pick(running('api'));
      var apiMs = Math.max(8, Math.round(s.metrics.p95 * (0.25 + rand() * 0.2)));
      var hops = [
        { key: 'edge', name: 'CDN and WAF', detail: 'TLS, bot and rate rules', ms: 4 },
        { key: 'gateway', name: 'Gateway', detail: gateway.id + ' · zone ' + gateway.zone, ms: 2 },
        { key: 'api', name: 'crm-api ' + api.version, detail: api.id + ' · zone ' + api.zone, ms: apiMs },
      ];
      if (options.write) {
        hops.push({ key: 'db', name: 'PostgreSQL', detail: 'primary · zone ' + s.db.primary + ' · one transaction: change, audit, outbox', ms: 9 });
      } else if (rand() < 0.7) {
        hops.push({ key: 'cache', name: 'Valkey', detail: 'cache hit', ms: 1 });
      } else {
        hops.push({ key: 'db', name: 'PostgreSQL', detail: 'cache miss · read from primary · zone ' + s.db.primary, ms: 6 });
      }
      trace.hops = hops;
      trace.status = options.write && options.method === 'POST' ? 201 : 200;
      trace.totalMs = hops.reduce(function (sum, h) { return sum + h.ms; }, 0);
      trace.retries = retries;
      trace.note = retries ? 'Succeeded after ' + retries + ' client retr' + (retries === 1 ? 'y' : 'ies') + '.' : '';
      if (options.job) {
        var job = { trace: trace, name: options.job, onDone: options.onJobDone, state: 'outbox', createdAt: s.t };
        trace.async = { state: brokerUp() ? 'queued' : 'outbox', job: options.job };
        if (brokerUp()) { job.state = 'queued'; job.queuedAt = s.t; }
        trace.jobName = options.job;
        s.jobs.push(job);
      }
      emit('trace', trace);
      if (options.onCommitted) options.onCommitted(trace);
    }

    // ---- lifecycle ------------------------------------------------------

    function reset() {
      s = {
        t: 0,
        version: '1.4.2',
        workerVersion: '1.4.2',
        rollout: null,
        zones: { a: { up: true }, b: { up: true }, c: { up: true } },
        nodes: [],
        pods: [],
        desired: { gateway: 3, web: 3, api: 6, worker: 2, nats: 3 },
        db: { primary: 'a', standby: 'b', state: 'ok', until: 0, rebuildAt: null },
        load: 1, loadTarget: 1, spike: false, blip: 0,
        outbox: 0, queue: 0, jobs: [], pendingWrites: [],
        brokerWasUp: true,
        hpaWindow: [], lastScaleDown: 0, workerIdleSince: null, rebalanceAt: null,
        traceSeq: 0,
        events: [],
        metrics: { rps: BASE_RPS, p95: 110, errors: 0, cpu: 40, apiReady: 6, apiDesired: 6, queue: 0, outbox: 0, workersReady: 2, nodesReady: 6, slo: 'ok' },
        history: { rps: [], p95: [], errors: [], apiReady: [], queue: [] },
      };
      ZONES.forEach(function (z) { addNode(z); addNode(z); });
      WORKLOADS.forEach(function (wl) {
        for (var i = 0; i < s.desired[wl]; i++) {
          var pod = newPod(wl, s.version, i);
          schedule(pod);
          pod.phase = 'Running';
        }
      });
      for (var i = 0; i < HISTORY; i++) {
        s.history.rps.push(BASE_RPS); s.history.p95.push(110); s.history.errors.push(0);
        s.history.apiReady.push(6); s.history.queue.push(0);
      }
      log('argocd', 'crm-prod is Synced and Healthy at image crm-api:' + s.version, 'ok');
      emit('tick', s);
    }

    function tickWithRebalance() {
      tick();
      if (s.rebalanceAt && s.t >= s.rebalanceAt && upZones().length === ZONES.length) {
        s.rebalanceAt = rebalance() ? s.t + 3 : null;
        if (!s.rebalanceAt) log('descheduler', 'Pods are spread evenly across three zones again', 'ok');
      }
    }

    reset();

    return {
      on: on,
      tick: tickWithRebalance,
      reset: reset,
      state: function () { return s; },
      failZone: failZone,
      restoreZone: restoreZone,
      killPod: killPod,
      setSpike: setSpike,
      deploy: deploy,
      brokerOutage: brokerOutage,
      brokerUp: brokerUp,
      request: request,
      running: running,
      alive: alive,
      ZONES: ZONES,
      SPEC: SPEC,
      NODE_CAPACITY: NODE_CAPACITY,
    };
  }

  var api = { create: create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ClusterSim = api;
})(typeof self !== 'undefined' ? self : this);
