/*
 * main.js: renders the CRM and the platform view, and connects the two.
 * Every write in the CRM becomes a request through the simulated cluster.
 */
(function () {
  'use strict';

  var sim = ClusterSim.create({ seed: (Date.now() % 2147483646) + 1 });
  CRM.load();

  var view = { tab: 'pipeline', query: '' };
  var savingIds = new Set();   // deals whose write is being retried
  var lastTrace = null;
  var searchTimer = null;

  function $(id) { return document.getElementById(id); }
  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  var euro = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  function shortEuro(n) {
    if (n >= 1e6) return '€' + (n / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'M';
    if (n >= 1e3) return '€' + Math.round(n / 1e3) + 'k';
    return '€' + n;
  }
  function initials(name) { return name.split(' ').map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase(); }
  function ago(at) {
    var mins = Math.max(0, Math.round((Date.now() - at) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + ' min ago';
    var hours = Math.round(mins / 60);
    if (hours < 24) return hours + ' h ago';
    return Math.round(hours / 24) + ' d ago';
  }
  function clock(t) {
    return 'T+' + String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }
  function matches() {
    if (!view.query) return true;
    var haystack = Array.prototype.join.call(arguments, ' ').toLowerCase();
    return haystack.indexOf(view.query) !== -1;
  }

  // =====================================================================
  // CRM
  // =====================================================================

  function settleScores() {
    CRM.state().deals.forEach(function (d) { if (d.scoring) CRM.applyScore(d.id, 'crm-worker'); });
  }

  function renderKpis() {
    var t = CRM.totals();
    $('crm-kpis').innerHTML =
      '<div><dt>Open pipeline</dt><dd>' + euro.format(t.open) + '</dd><dd class="sub">' + t.count + ' deals</dd></div>' +
      '<div><dt>Weighted forecast</dt><dd>' + euro.format(Math.round(t.weighted)) + '</dd><dd class="sub">by stage probability</dd></div>' +
      '<div><dt>Won this quarter</dt><dd>' + euro.format(t.won) + '</dd><dd class="sub">closed deals</dd></div>';
  }

  function dealCard(d) {
    var index = CRM.stageIndex(d.stage);
    var prev = CRM.STAGES[index - 1], next = CRM.STAGES[index + 1];
    var band = d.score === null ? 'none' : d.score >= 70 ? 'high' : d.score >= 45 ? 'mid' : 'low';
    var scoreText = d.scoring ? '…' : d.score;
    var scoreTitle = d.scoring ? 'Lead score is being recalculated by a worker' : 'Lead score ' + d.score + ' of 100';
    return '<article class="deal" draggable="true" data-id="' + d.id + '">' +
      '<header><h4>' + esc(d.name) + '</h4>' +
      '<span class="score" data-band="' + band + '"' + (d.scoring ? ' data-busy="true"' : '') + ' title="' + scoreTitle + '">' + scoreText + '</span></header>' +
      '<p class="deal-account">' + esc(CRM.account(d.accountId).name) + '</p>' +
      (savingIds.has(d.id) ? '<p class="saving">Saving. Retrying during database failover</p>' : '') +
      '<footer><span class="amount">' + euro.format(d.amount) + '</span>' +
      '<span class="owner" title="Owner: ' + esc(d.owner) + '">' + initials(d.owner) + '</span>' +
      '<span class="moves">' +
      '<button type="button" data-move="' + (prev ? prev.id : '') + '"' + (prev ? '' : ' disabled') +
      ' aria-label="Move ' + esc(d.name) + ' back' + (prev ? ' to ' + prev.name : '') + '">←</button>' +
      '<button type="button" data-move="' + (next ? next.id : '') + '"' + (next ? '' : ' disabled') +
      ' aria-label="Move ' + esc(d.name) + ' forward' + (next ? ' to ' + next.name : '') + '">→</button>' +
      '</span></footer></article>';
  }

  function renderPipeline() {
    var deals = CRM.state().deals;
    return '<div class="board">' + CRM.STAGES.map(function (stage) {
      var inStage = deals.filter(function (d) {
        return d.stage === stage.id && matches(d.name, CRM.account(d.accountId).name, d.owner);
      });
      var total = inStage.reduce(function (sum, d) { return sum + d.amount; }, 0);
      return '<section class="column" data-stage="' + stage.id + '" aria-label="' + stage.name + '">' +
        '<header><h3>' + stage.name + '</h3><span class="count">' + inStage.length + '</span>' +
        '<span class="column-total">' + shortEuro(total) + '</span></header>' +
        '<div class="cards">' + (inStage.map(dealCard).join('') || '<p class="empty">No deals</p>') + '</div></section>';
    }).join('') + '</div>';
  }

  function renderAccounts() {
    var s = CRM.state();
    var rows = s.accounts.filter(function (a) { return matches(a.name, a.industry, a.city, a.owner); }).map(function (a) {
      var open = s.deals.filter(function (d) { return d.accountId === a.id && d.stage !== 'won'; });
      var value = open.reduce(function (sum, d) { return sum + d.amount; }, 0);
      return '<tr><th scope="row">' + esc(a.name) + '</th><td>' + esc(a.industry) + '</td><td>' + esc(a.city) + '</td><td>' +
        esc(a.owner) + '</td><td class="num">' + open.length + '</td><td class="num">' + euro.format(value) + '</td></tr>';
    }).join('');
    return '<div class="table-wrap"><table><thead><tr><th scope="col">Account</th><th scope="col">Industry</th><th scope="col">City</th>' +
      '<th scope="col">Owner</th><th scope="col" class="num">Open deals</th><th scope="col" class="num">Pipeline</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="6" class="empty">No accounts match</td></tr>') + '</tbody></table></div>';
  }

  function accountOptions() {
    return CRM.state().accounts.map(function (a) { return '<option value="' + a.id + '">' + esc(a.name) + '</option>'; }).join('');
  }

  function renderContacts() {
    var s = CRM.state();
    var rows = s.contacts.filter(function (c) { return matches(c.name, c.title, c.email, CRM.account(c.accountId).name); }).map(function (c) {
      return '<tr><th scope="row">' + esc(c.name) + '</th><td>' + esc(c.title) + '</td><td>' + esc(CRM.account(c.accountId).name) +
        '</td><td class="mono">' + esc(c.email) + '</td></tr>';
    }).join('');
    return '<form class="inline-form" id="contact-form">' +
      '<label for="contact-name">Name</label><input id="contact-name" name="name" required maxlength="60" placeholder="Full name">' +
      '<label for="contact-title">Job title</label><input id="contact-title" name="title" maxlength="60" placeholder="Job title">' +
      '<label for="contact-account">Account</label><select id="contact-account" name="accountId">' + accountOptions() + '</select>' +
      '<button class="btn primary">Add contact</button></form>' +
      '<div class="table-wrap"><table><thead><tr><th scope="col">Name</th><th scope="col">Title</th><th scope="col">Account</th>' +
      '<th scope="col">Email</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="4" class="empty">No contacts match</td></tr>') + '</tbody></table></div>';
  }

  function renderActivity() {
    var items = CRM.state().activity.filter(function (a) { return matches(a.text); }).map(function (a) {
      return '<li data-kind="' + a.kind + '"><span class="dot" aria-hidden="true"></span><p>' + esc(a.text) + '</p><time>' + ago(a.at) + '</time></li>';
    }).join('');
    return '<ol class="timeline">' + (items || '<li class="empty">No activity matches</li>') + '</ol>';
  }

  function renderCRM() {
    renderKpis();
    var html = view.tab === 'pipeline' ? renderPipeline()
      : view.tab === 'accounts' ? renderAccounts()
      : view.tab === 'contacts' ? renderContacts()
      : renderActivity();
    var container = $('crm-view');
    container.innerHTML = html;
    container.setAttribute('aria-labelledby', 'tab-' + view.tab);
    document.querySelectorAll('.tabs [role="tab"]').forEach(function (tab) {
      tab.setAttribute('aria-selected', String(tab.dataset.tab === view.tab));
    });
  }

  // ---- CRM actions become platform requests ---------------------------

  function moveDeal(id, toStage) {
    var result = CRM.moveDeal(id, toStage);
    if (!result) return;
    var trace = sim.request({
      method: 'PATCH',
      path: '/api/v1/deals/' + id,
      label: 'Move “' + result.deal.name + '” to ' + CRM.stage(toStage).name,
      write: true,
      job: 'recalculate the lead score',
      onCommitted: function () { savingIds.delete(id); renderCRM(); },
      onJobDone: function (worker) { CRM.applyScore(id, worker.id); renderCRM(); },
    });
    if (trace.status === 'retrying') savingIds.add(id);
    renderCRM();
  }

  function createDeal(input) {
    var d = CRM.addDeal(input);
    var trace = sim.request({
      method: 'POST',
      path: '/api/v1/deals',
      label: 'Create “' + d.name + '”',
      write: true,
      job: 'score the new deal',
      onCommitted: function () { savingIds.delete(d.id); renderCRM(); },
      onJobDone: function (worker) { CRM.applyScore(d.id, worker.id); renderCRM(); },
    });
    if (trace.status === 'retrying') savingIds.add(d.id);
    view.tab = 'pipeline';
    renderCRM();
  }

  function createContact(input) {
    var c = CRM.addContact(input);
    sim.request({
      method: 'POST',
      path: '/api/v1/contacts',
      label: 'Add contact ' + c.name,
      write: true,
      job: 'rescore deals for the account',
      onJobDone: function (worker) { CRM.rescoreAccount(c.accountId, worker.id); renderCRM(); },
    });
    renderCRM();
  }

  function readView() {
    sim.request({ method: 'GET', path: '/api/v1/' + (view.tab === 'pipeline' ? 'deals' : view.tab), label: 'Load ' + view.tab });
  }

  function bindCRM() {
    document.querySelector('.tabs').addEventListener('click', function (event) {
      var tab = event.target.closest('[role="tab"]');
      if (!tab || tab.dataset.tab === view.tab) return;
      view.tab = tab.dataset.tab;
      renderCRM();
      readView();
    });

    $('crm-search').addEventListener('input', function (event) {
      view.query = event.target.value.trim().toLowerCase();
      renderCRM();
      clearTimeout(searchTimer);
      if (view.query) {
        searchTimer = setTimeout(function () {
          sim.request({ method: 'GET', path: '/api/v1/search?q=' + encodeURIComponent(view.query.slice(0, 24)), label: 'Search' });
        }, 500);
      }
    });

    var crmView = $('crm-view');
    crmView.addEventListener('click', function (event) {
      var button = event.target.closest('button[data-move]');
      if (!button || !button.dataset.move) return;
      var id = button.closest('.deal').dataset.id;
      moveDeal(id, button.dataset.move);
      // Keep keyboard focus on the same deal after the board is redrawn.
      var again = crmView.querySelector('.deal[data-id="' + id + '"] button[data-move]:not([disabled])');
      if (again) again.focus();
    });
    crmView.addEventListener('submit', function (event) {
      if (event.target.id !== 'contact-form') return;
      event.preventDefault();
      var data = new FormData(event.target);
      if (!String(data.get('name')).trim()) return;
      createContact({ name: data.get('name'), title: data.get('title'), accountId: data.get('accountId') });
    });

    // Drag and drop between stages. The arrow buttons do the same job.
    crmView.addEventListener('dragstart', function (event) {
      var card = event.target.closest('.deal');
      if (!card) return;
      event.dataTransfer.setData('text/plain', card.dataset.id);
      event.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
    });
    crmView.addEventListener('dragend', function (event) {
      var card = event.target.closest('.deal');
      if (card) card.classList.remove('dragging');
      crmView.querySelectorAll('.column.over').forEach(function (c) { c.classList.remove('over'); });
    });
    crmView.addEventListener('dragover', function (event) {
      var column = event.target.closest('.column');
      if (!column) return;
      event.preventDefault();
      crmView.querySelectorAll('.column.over').forEach(function (c) { if (c !== column) c.classList.remove('over'); });
      column.classList.add('over');
    });
    crmView.addEventListener('drop', function (event) {
      var column = event.target.closest('.column');
      if (!column) return;
      event.preventDefault();
      moveDeal(event.dataTransfer.getData('text/plain'), column.dataset.stage);
    });

    var dialog = $('deal-dialog');
    $('new-deal').addEventListener('click', function () {
      $('deal-account').innerHTML = accountOptions();
      $('deal-owner').innerHTML = CRM.OWNERS.map(function (o) { return '<option>' + esc(o) + '</option>'; }).join('');
      $('deal-name').value = '';
      dialog.showModal();
    });
    $('deal-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (event.submitter && event.submitter.value === 'cancel') { dialog.close(); return; }
      var data = new FormData(event.target);
      if (!String(data.get('name')).trim()) return;
      dialog.close();
      createDeal({ name: data.get('name'), accountId: data.get('accountId'), amount: data.get('amount'), owner: data.get('owner') });
    });

    $('reset-crm').addEventListener('click', function () {
      CRM.reset();
      savingIds.clear();
      renderCRM();
    });
  }

  // =====================================================================
  // Platform
  // =====================================================================

  var HINTS = {
    start: 'Pick a scenario, or move a deal in the CRM to send a request through the platform.',
    zoneDb: 'Zone a held the database primary. Watch the standby get promoted, then move a deal: the write retries and applies once.',
    zone: 'A third of the pods are gone. Watch the survivors take the traffic while replacements start in the other two zones.',
    restore: 'The zone is back. Nodes rejoin, and pods are moved one at a time until the spread is even again.',
    spikeOn: 'Load climbs to five times normal. Latency rises until the autoscaler adds API pods, then nodes if there is no room.',
    spikeOff: 'Load falls at once, but the API scales in slowly. Scaling down too eagerly causes the next outage.',
    deploy: 'New pods start alongside the old ones. An old pod is removed only when a new one is ready, so capacity never drops.',
    kill: 'One pod is gone. The gateway stops routing to it and the ReplicaSet starts a replacement.',
    broker: 'Two of three NATS nodes are down, so there is no quorum. Move a deal now: it saves, and the event waits in the outbox.',
    reset: 'Cluster reset to its starting state.',
  };
  function hint(key) { $('hint').textContent = HINTS[key]; }

  var TILES = [
    { key: 'rps', label: 'Requests / s', value: function (m) { return Math.round(m.rps); } },
    { key: 'p95', label: 'p95 latency', value: function (m) { return Math.round(m.p95) + ' ms'; }, limit: 400, note: 'target 400 ms' },
    { key: 'errors', label: 'Error rate', value: function (m) { return (m.errors < 10 ? m.errors.toFixed(1) : Math.round(m.errors)) + '%'; }, limit: 0.1, note: 'budget 0.1%' },
    { key: 'apiReady', label: 'API pods ready', value: function (m) { return m.apiReady + ' of ' + m.apiDesired; }, note: 'scales 6 to 24' },
    { key: 'queue', label: 'Jobs queued', value: function (m) { return Math.round(m.queue + m.outbox); }, note: '20 per worker' },
  ];

  function buildTiles() {
    $('tiles').innerHTML = TILES.map(function (tile) {
      return '<div class="tile" data-key="' + tile.key + '"><span class="tile-label">' + tile.label + '</span>' +
        '<strong class="tile-value"></strong><canvas height="32" aria-hidden="true"></canvas>' +
        '<span class="tile-note">' + (tile.note || '&nbsp;') + '</span></div>';
    }).join('');
  }

  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  function sparkline(canvas, data, limit, breached) {
    var ratio = window.devicePixelRatio || 1;
    var width = canvas.clientWidth, height = 32;
    if (!width) return;
    if (canvas.width !== Math.round(width * ratio)) { canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio); }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    var max = Math.max.apply(null, data.concat(limit ? [limit * 1.25] : [1])) || 1;
    var stroke = breached ? cssVar('--crit') : cssVar('--accent');
    function x(i) { return (i / (data.length - 1)) * (width - 4) + 2; }
    function y(v) { return height - 3 - (v / max) * (height - 8); }
    if (limit) {
      ctx.strokeStyle = cssVar('--line-strong');
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(0, y(limit)); ctx.lineTo(width, y(limit)); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.beginPath();
    data.forEach(function (v, i) { if (i) ctx.lineTo(x(i), y(v)); else ctx.moveTo(x(i), y(v)); });
    ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.lineJoin = 'round'; ctx.stroke();
    ctx.lineTo(x(data.length - 1), height); ctx.lineTo(x(0), height); ctx.closePath();
    ctx.globalAlpha = 0.12; ctx.fillStyle = stroke; ctx.fill(); ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(x(data.length - 1), y(data[data.length - 1]), 2.5, 0, Math.PI * 2); ctx.fillStyle = stroke; ctx.fill();
  }

  function renderTiles(s) {
    TILES.forEach(function (tile) {
      var el = document.querySelector('.tile[data-key="' + tile.key + '"]');
      var breached = tile.limit ? s.metrics[tile.key] >= tile.limit : false;
      if (tile.key === 'apiReady') breached = s.metrics.apiReady < Math.min(6, s.metrics.apiDesired);
      el.dataset.breached = String(breached);
      el.querySelector('.tile-value').textContent = tile.value(s.metrics);
      sparkline(el.querySelector('canvas'), s.history[tile.key], tile.limit, breached);
    });
  }

  function renderZoneControls(s) {
    var down = sim.ZONES.filter(function (z) { return !s.zones[z].up; })[0];
    $('zone-controls').innerHTML = sim.ZONES.map(function (z) {
      var isDown = z === down;
      return '<button class="btn' + (isDown ? ' danger' : '') + '" data-zone="' + z + '"' +
        (down && !isDown ? ' disabled title="The design tolerates one zone at a time. Two is a regional event."' : '') + '>' +
        (isDown ? 'Restore zone ' + z : 'Fail zone ' + z) + '</button>';
    }).join('');
  }

  function podHtml(p, s) {
    var isNew = s.rollout && p.version === s.rollout.to;
    return '<i class="pod" data-wl="' + p.wl + '" data-phase="' + p.phase + '"' + (isNew ? ' data-new="true"' : '') +
      ' title="' + p.id + ' · ' + p.phase + (p.wl === 'api' ? ' · ' + p.version : '') + '"></i>';
  }

  function renderZones(s) {
    $('zones').innerHTML = sim.ZONES.map(function (z) {
      var up = s.zones[z].up;
      var nodes = s.nodes.filter(function (n) { return n.zone === z; }).map(function (n) {
        var pods = s.pods.filter(function (p) { return p.node === n.id && p.phase !== 'Pending'; });
        var slots = '';
        for (var i = 0; i < sim.NODE_CAPACITY; i++) slots += pods[i] ? podHtml(pods[i], s) : '<i class="slot"></i>';
        var status = n.ready ? '' : (up ? 'joining' : 'NotReady');
        return '<div class="node" data-ready="' + n.ready + '"><span class="node-name">' + n.id +
          (status ? ' <em>' + status + '</em>' : '') + '</span><div class="slots">' + slots + '</div></div>';
      }).join('');
      var role = s.db.primary === z ? (s.db.state === 'failover' ? 'PostgreSQL primary, unreachable' : 'PostgreSQL primary')
        : s.db.standby === z ? (s.db.state === 'failover' ? 'PostgreSQL standby, being promoted' : 'PostgreSQL standby')
        : 'No database node';
      var roleState = s.db.primary === z || s.db.standby === z ? (s.db.state === 'failover' ? 'warn' : 'ok') : 'none';
      var running = s.pods.filter(function (p) { return p.zone === z && p.phase === 'Running'; }).length;
      return '<section class="zone" data-up="' + up + '" aria-label="Zone ' + z + ', ' + (up ? running + ' pods running' : 'unreachable') + '">' +
        '<header><h4>Zone ' + z + '</h4><span class="pill small" data-state="' + (up ? 'ok' : 'crit') + '">' + (up ? 'Up' : 'Unreachable') + '</span></header>' +
        '<div class="nodes">' + nodes + '</div>' +
        '<p class="zone-db" data-state="' + roleState + '">' + role + '</p></section>';
    }).join('');

    var pending = s.pods.filter(function (p) { return p.phase === 'Pending'; });
    $('pending').innerHTML = pending.length
      ? '<strong>Pending</strong> ' + pending.slice(0, 6).map(function (p) {
          return '<span>' + podHtml(p, s) + p.id + (p.reason ? ' <em>' + p.reason + '</em>' : '') + '</span>';
        }).join('') + (pending.length > 6 ? '<span>and ' + (pending.length - 6) + ' more</span>' : '')
      : '';
  }

  function renderServices(s) {
    var db = s.db;
    var brokers = sim.running('nats').length;
    var cards = [
      {
        name: 'PostgreSQL', sub: 'managed, outside the cluster',
        state: db.state === 'failover' ? 'crit' : db.standby ? 'ok' : 'warn',
        text: db.state === 'failover' ? 'Failing over to zone ' + db.standby + '. Writes are retried'
          : db.standby ? 'Primary in zone ' + db.primary + ', standby in zone ' + db.standby
          : 'Primary in zone ' + db.primary + '. Standby is being rebuilt',
      },
      { name: 'Valkey', sub: 'managed cache', state: 'ok', text: 'Healthy. Disposable by design' },
      {
        name: 'Outbox', sub: 'table in PostgreSQL',
        state: s.outbox >= 1 ? 'warn' : 'ok',
        text: s.outbox >= 1 ? Math.round(s.outbox) + ' events waiting for the broker' : 'Empty. Events are relayed as they commit',
      },
      {
        name: 'NATS JetStream', sub: brokers + ' of 3 nodes',
        state: brokers >= 3 ? 'ok' : brokers === 2 ? 'warn' : 'crit',
        text: brokers >= 2 ? Math.round(s.queue) + ' messages pending, ' + s.metrics.workersReady + (s.metrics.workersReady === 1 ? ' worker' : ' workers') : 'No quorum. Not accepting messages',
      },
    ];
    $('services').innerHTML = cards.map(function (c) {
      return '<div class="service" data-state="' + c.state + '"><h4>' + c.name + '</h4><span class="service-sub">' + c.sub +
        '</span><p>' + c.text + '</p></div>';
    }).join('');
  }

  function renderEvents(s) {
    $('event-log').innerHTML = s.events.slice(0, 14).map(function (e) {
      return '<li data-level="' + e.level + '"><time>' + clock(e.t) + '</time><b>' + esc(e.source) + '</b><span>' + esc(e.message) + '</span></li>';
    }).join('');
  }

  function renderPlatform(s) {
    $('sim-clock').textContent = clock(s.t);
    var pill = $('slo-pill');
    pill.dataset.state = s.metrics.slo;
    pill.textContent = s.metrics.slo === 'ok' ? 'Within SLO' : s.metrics.slo === 'warn' ? 'Burning error budget' : 'SLO breached';
    renderZoneControls(s);
    renderTiles(s);
    renderZones(s);
    renderServices(s);
    renderEvents(s);
    var deployButton = $('ctl-deploy');
    deployButton.disabled = !!s.rollout;
    deployButton.textContent = s.rollout ? 'Rolling out ' + s.rollout.to : 'Ship a release';
    $('ctl-broker').disabled = sim.running('nats').length < 3;
  }

  function renderTrace() {
    var t = lastTrace;
    var body = $('trace-body');
    if (!t) { body.innerHTML = '<p class="trace-empty">No request yet.</p>'; return; }
    var state = t.status === 'retrying' ? 'warn' : t.status >= 500 ? 'crit' : 'ok';
    var statusText = t.status === 'retrying' ? 'Retrying' : t.status + (t.totalMs ? ' in ' + t.totalMs + ' ms' : '');
    var html = '<p class="trace-line"><code>' + esc(t.method + ' ' + t.path) + '</code>' +
      '<span class="pill small" data-state="' + state + '">' + statusText + '</span>' +
      (t.label ? '<span class="trace-label">' + esc(t.label) + '</span>' : '') + '</p>';
    if (t.hops.length) {
      html += '<ol class="hops">' + t.hops.map(function (h) {
        return '<li data-key="' + h.key + '"><b>' + esc(h.name) + '</b><span>' + esc(h.detail) + '</span><em>' + h.ms + ' ms</em></li>';
      }).join('') + '</ol>';
    }
    if (t.async && t.hops.length) {
      var a = t.async;
      var text = a.state === 'done'
        ? 'Outbox, then NATS, then <code>' + esc(a.worker) + '</code> in zone ' + a.zone + ' finished the job'
        : a.state === 'outbox'
          ? 'The event is waiting in the outbox because the broker has no quorum. Nothing is lost'
          : 'Event committed to the outbox and queued on NATS for a worker';
      html += '<p class="trace-async" data-state="' + a.state + '"><strong>After the response:</strong> ' +
        esc(t.jobName || '') + '. ' + text + '.</p>';
    }
    if (t.note) html += '<p class="trace-note">' + esc(t.note) + '</p>';
    body.innerHTML = html;
  }

  function bindPlatform() {
    $('zone-controls').addEventListener('click', function (event) {
      var button = event.target.closest('button[data-zone]');
      if (!button || button.disabled) return;
      var zone = button.dataset.zone, s = sim.state();
      if (s.zones[zone].up) {
        var hadPrimary = s.db.primary === zone;
        if (sim.failZone(zone)) hint(hadPrimary ? 'zoneDb' : 'zone');
      } else if (sim.restoreZone(zone)) {
        hint('restore');
      }
      renderPlatform(sim.state());
      var again = document.querySelector('#zone-controls [data-zone="' + zone + '"]');
      if (again) again.focus();
    });
    $('ctl-spike').addEventListener('click', function (event) {
      var on = !sim.state().spike;
      sim.setSpike(on);
      event.currentTarget.setAttribute('aria-pressed', String(on));
      event.currentTarget.textContent = on ? 'Stop 5× load' : 'Send 5× load';
      hint(on ? 'spikeOn' : 'spikeOff');
      renderPlatform(sim.state());
    });
    $('ctl-deploy').addEventListener('click', function () { if (sim.deploy()) hint('deploy'); renderPlatform(sim.state()); });
    $('ctl-kill').addEventListener('click', function () { if (sim.killPod()) hint('kill'); renderPlatform(sim.state()); });
    $('ctl-broker').addEventListener('click', function () { if (sim.brokerOutage()) hint('broker'); renderPlatform(sim.state()); });
    $('ctl-reset').addEventListener('click', function () {
      sim.reset();
      lastTrace = null;
      savingIds.clear();
      settleScores();
      $('ctl-spike').setAttribute('aria-pressed', 'false');
      $('ctl-spike').textContent = 'Send 5× load';
      hint('reset');
      renderCRM();
      readView();
    });
  }

  // =====================================================================
  // Start
  // =====================================================================

  settleScores();
  buildTiles();
  bindCRM();
  bindPlatform();

  sim.on('tick', renderPlatform);
  sim.on('trace', function (trace) {
    if (!lastTrace || trace.id >= lastTrace.id) { lastTrace = trace; renderTrace(); }
  });

  renderCRM();
  renderPlatform(sim.state());
  readView();
  hint('start');

  setInterval(function () { if (!document.hidden) sim.tick(); }, 1000);
  window.addEventListener('resize', function () { renderTiles(sim.state()); });
})();
