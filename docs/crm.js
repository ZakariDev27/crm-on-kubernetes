/*
 * crm.js: the data and rules of the sample CRM. No DOM code lives here.
 * All companies and people are invented.
 */
(function (root) {
  'use strict';

  var STORAGE_KEY = 'tidewater-crm-v1';
  var STAGES = [
    { id: 'lead', name: 'Lead', probability: 0.1 },
    { id: 'qualified', name: 'Qualified', probability: 0.25 },
    { id: 'proposal', name: 'Proposal', probability: 0.5 },
    { id: 'negotiation', name: 'Negotiation', probability: 0.75 },
    { id: 'won', name: 'Won', probability: 1 },
  ];
  var OWNERS = ['Amara Osei', 'Jonas Lindqvist', 'Priya Raman', 'Tomás Herrera'];
  var HOUR = 3600 * 1000;

  function seed() {
    var now = Date.now();
    return {
      seq: 200,
      accounts: [
        { id: 'a1', name: 'Brightwater Hydraulics', industry: 'Fluid power', city: 'Leeds', owner: OWNERS[0] },
        { id: 'a2', name: 'Kestrel Packaging', industry: 'Packaging', city: 'Rotterdam', owner: OWNERS[1] },
        { id: 'a3', name: 'Oldfield Fasteners', industry: 'Fasteners', city: 'Sheffield', owner: OWNERS[0] },
        { id: 'a4', name: 'Marlowe Cold Chain', industry: 'Logistics', city: 'Hamburg', owner: OWNERS[2] },
        { id: 'a5', name: 'Penrose Robotics', industry: 'Automation', city: 'Eindhoven', owner: OWNERS[1] },
        { id: 'a6', name: 'Quayside Marine Supply', industry: 'Marine', city: 'Antwerp', owner: OWNERS[3] },
        { id: 'a7', name: 'Hartwell Conveyors', industry: 'Materials handling', city: 'Lyon', owner: OWNERS[3] },
        { id: 'a8', name: 'Solvik Process Controls', industry: 'Instrumentation', city: 'Gothenburg', owner: OWNERS[2] },
      ],
      contacts: [
        { id: 'c1', name: 'Imogen Hale', title: 'Maintenance Manager', accountId: 'a1', email: 'imogen.hale@brightwater.example' },
        { id: 'c2', name: 'Ruben de Vries', title: 'Procurement Lead', accountId: 'a2', email: 'ruben.devries@kestrel.example' },
        { id: 'c3', name: 'Callum Shaw', title: 'Operations Director', accountId: 'a3', email: 'callum.shaw@oldfield.example' },
        { id: 'c4', name: 'Lena Brandt', title: 'Fleet Engineer', accountId: 'a4', email: 'lena.brandt@marlowe.example' },
        { id: 'c5', name: 'Sanne Kuipers', title: 'Head of Engineering', accountId: 'a5', email: 'sanne.kuipers@penrose.example' },
        { id: 'c6', name: 'Wout Janssens', title: 'Stores Supervisor', accountId: 'a6', email: 'wout.janssens@quayside.example' },
        { id: 'c7', name: 'Élise Garnier', title: 'Plant Manager', accountId: 'a7', email: 'elise.garnier@hartwell.example' },
        { id: 'c8', name: 'Henrik Nyberg', title: 'Buyer', accountId: 'a8', email: 'henrik.nyberg@solvik.example' },
        { id: 'c9', name: 'Dana Whitlock', title: 'Finance Controller', accountId: 'a1', email: 'dana.whitlock@brightwater.example' },
        { id: 'c10', name: 'Mirte Bos', title: 'Line Supervisor', accountId: 'a2', email: 'mirte.bos@kestrel.example' },
      ],
      deals: [
        { id: 'd101', name: 'Pump line refit', accountId: 'a1', amount: 84000, stage: 'proposal', owner: OWNERS[0], score: 61 },
        { id: 'd102', name: 'Annual consumables contract', accountId: 'a2', amount: 132000, stage: 'negotiation', owner: OWNERS[1], score: 82 },
        { id: 'd103', name: 'Stainless range trial', accountId: 'a3', amount: 18500, stage: 'lead', owner: OWNERS[0], score: 24 },
        { id: 'd104', name: 'Reefer spares framework', accountId: 'a4', amount: 56000, stage: 'qualified', owner: OWNERS[2], score: 44 },
        { id: 'd105', name: 'Gripper pneumatics', accountId: 'a5', amount: 41000, stage: 'proposal', owner: OWNERS[1], score: 58 },
        { id: 'd106', name: 'Deck hardware restock', accountId: 'a6', amount: 23000, stage: 'qualified', owner: OWNERS[3], score: 41 },
        { id: 'd107', name: 'Conveyor bearing programme', accountId: 'a7', amount: 97000, stage: 'lead', owner: OWNERS[3], score: 33 },
        { id: 'd108', name: 'Sensor calibration kits', accountId: 'a8', amount: 12500, stage: 'won', owner: OWNERS[2], score: 100 },
        { id: 'd109', name: 'Hose assembly standardisation', accountId: 'a1', amount: 37000, stage: 'qualified', owner: OWNERS[0], score: 47 },
        { id: 'd110', name: 'Second site rollout', accountId: 'a2', amount: 68000, stage: 'lead', owner: OWNERS[1], score: 30 },
        { id: 'd111', name: 'Safety stock agreement', accountId: 'a7', amount: 45000, stage: 'negotiation', owner: OWNERS[3], score: 77 },
        { id: 'd112', name: 'Valve automation pilot', accountId: 'a5', amount: 29000, stage: 'won', owner: OWNERS[1], score: 100 },
      ],
      activity: [
        { at: now - 0.4 * HOUR, kind: 'call', text: 'Jonas Lindqvist called Ruben de Vries about contract terms for Kestrel Packaging' },
        { at: now - 2 * HOUR, kind: 'stage', text: 'Safety stock agreement moved to Negotiation' },
        { at: now - 5 * HOUR, kind: 'email', text: 'Email from Imogen Hale synced: revised pump schedule' },
        { at: now - 26 * HOUR, kind: 'won', text: 'Valve automation pilot marked Won for Penrose Robotics' },
        { at: now - 30 * HOUR, kind: 'meeting', text: 'Site visit logged at Hartwell Conveyors, Lyon' },
      ],
    };
  }

  var state;

  function save() {
    try { root.localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (err) { /* storage is optional */ }
  }
  function load() {
    state = null;
    try {
      var raw = root.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.deals) && Array.isArray(parsed.accounts)) state = parsed;
      }
    } catch (err) { /* fall through to the sample data */ }
    if (!state) state = seed();
    return state;
  }
  function reset() { state = seed(); save(); return state; }

  function stage(id) { return STAGES.find(function (s) { return s.id === id; }); }
  function stageIndex(id) { return STAGES.findIndex(function (s) { return s.id === id; }); }
  function account(id) { return state.accounts.find(function (a) { return a.id === id; }); }
  function deal(id) { return state.deals.find(function (d) { return d.id === id; }); }

  function logActivity(kind, text) {
    state.activity.unshift({ at: Date.now(), kind: kind, text: text });
    if (state.activity.length > 60) state.activity.length = 60;
  }

  // The rule the crm-worker applies when a deal changes.
  function scoreFor(d) {
    if (d.stage === 'won') return 100;
    var score = 18 + stageIndex(d.stage) * 17;
    if (d.amount >= 100000) score += 9; else if (d.amount >= 50000) score += 5;
    score += Math.min(8, state.contacts.filter(function (c) { return c.accountId === d.accountId; }).length * 3);
    score += state.deals.some(function (o) { return o.accountId === d.accountId && o.stage === 'won'; }) ? 6 : 0;
    return Math.max(5, Math.min(97, score));
  }

  function moveDeal(id, toStage) {
    var d = deal(id);
    if (!d || !stage(toStage) || d.stage === toStage) return null;
    var from = d.stage;
    d.stage = toStage;
    d.scoring = true; // cleared when the worker reports back
    logActivity(toStage === 'won' ? 'won' : 'stage', d.name + (toStage === 'won' ? ' marked Won for ' + account(d.accountId).name : ' moved to ' + stage(toStage).name));
    save();
    return { deal: d, from: from, to: toStage };
  }

  function addDeal(input) {
    var d = {
      id: 'd' + (++state.seq),
      name: String(input.name).trim().slice(0, 60),
      accountId: input.accountId,
      amount: Math.max(0, Math.round(Number(input.amount) || 0)),
      stage: 'lead',
      owner: input.owner,
      score: null,
      scoring: true,
    };
    state.deals.push(d);
    logActivity('new', 'New deal created: ' + d.name + ' for ' + account(d.accountId).name);
    save();
    return d;
  }

  function addContact(input) {
    var acc = account(input.accountId);
    var c = {
      id: 'c' + (++state.seq),
      name: String(input.name).trim().slice(0, 60),
      title: String(input.title || '').trim().slice(0, 60),
      accountId: input.accountId,
      email: String(input.name).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '') +
        '@' + acc.name.split(' ')[0].toLowerCase() + '.example',
    };
    state.contacts.push(c);
    logActivity('new', 'New contact added: ' + c.name + ' at ' + acc.name);
    save();
    return c;
  }

  function applyScore(id, workerName) {
    var d = deal(id);
    if (!d) return;
    var before = d.score;
    d.score = scoreFor(d);
    d.scoring = false;
    logActivity('score', 'Lead score for ' + d.name + ' recalculated by ' + workerName + ': ' + (before === null ? 'new' : before) + ' to ' + d.score);
    save();
  }

  function rescoreAccount(accountId, workerName) {
    state.deals.filter(function (d) { return d.accountId === accountId && d.stage !== 'won'; })
      .forEach(function (d) { d.score = scoreFor(d); });
    logActivity('score', 'Lead scores for ' + account(accountId).name + ' recalculated by ' + workerName);
    save();
  }

  function totals() {
    var open = 0, weighted = 0, won = 0;
    state.deals.forEach(function (d) {
      if (d.stage === 'won') won += d.amount;
      else { open += d.amount; weighted += d.amount * stage(d.stage).probability; }
    });
    return { open: open, weighted: weighted, won: won, count: state.deals.filter(function (d) { return d.stage !== 'won'; }).length };
  }

  root.CRM = {
    STAGES: STAGES,
    OWNERS: OWNERS,
    load: load,
    reset: reset,
    state: function () { return state; },
    stage: stage,
    stageIndex: stageIndex,
    account: account,
    deal: deal,
    moveDeal: moveDeal,
    addDeal: addDeal,
    addContact: addContact,
    applyScore: applyScore,
    rescoreAccount: rescoreAccount,
    totals: totals,
  };
})(typeof self !== 'undefined' ? self : this);
