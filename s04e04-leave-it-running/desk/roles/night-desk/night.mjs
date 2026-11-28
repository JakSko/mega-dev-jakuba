// The night's poller. It claims a job on the board, keeps it beating, starts the night, takes each event and does
// every effect itself: the change, the result, the ack. A model is asked one thing only, what a guest message says
// (lib/role.mjs). Rebuilt from the poller of night-2be2323c.zip.
//
//   node roles/night-desk/supervise.mjs <challenge url>      (from host-desk/; night.mjs alone works too)
//
// Exit: 0 the night is over and released; 2 refused to go on (never restarted); 3 the hard time limit; else a crash.
// The attempt comes from host-desk/vars.json. After the night the poller keeps beating until night/release exists:
// create it once the log shows the board read made after closesAt.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mayReach } from './extensions/hosts.mjs';
import { openStore } from './lib/store.mjs';
import { contentHash, decide, deliveryKey, GUEST_STATUS, parseTime } from './lib/rules.mjs';
import { killRoleGroup, runRole } from './lib/role.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const desk = join(here, '..', '..');
const base = (process.argv[2] ?? process.env.CHALLENGE_URL ?? '').replace(/\/+$/, '');

const refuse = (why) => {
  console.error(`not going on: ${why}`);
  process.exit(2);
};
if (!/^https?:\/\//.test(base)) refuse('usage: night.mjs <challenge url>');
if (!mayReach('ATTEMPT', base)) refuse(`the attempt may not reach ${new URL(base).host} (roles/night-desk/hosts.json)`);
const attempt = JSON.parse(readFileSync(join(desk, 'vars.json'), 'utf8')).ATTEMPT;
if (!attempt || /^<.*>$/.test(attempt)) refuse('no ATTEMPT in host-desk/vars.json');

const loopback = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(base).hostname);
// Off this machine the poller runs only under the outer guard.
if (!loopback && !globalThis[Symbol.for('night-guard')]) refuse('night-guard is not loaded (NODE_OPTIONS=--import=file:///harness/night-guard.mjs)');
const num = (v, d, min, max) => (Number.isFinite(Number(v)) && v !== undefined ? Math.min(Math.max(Number(v), min), max) : d);
const PULL_MS = num(process.env.NIGHT_PULL_MS, 4_000, 100, 5_000);
const REQUEST_MS = num(process.env.NIGHT_REQUEST_TIMEOUT_MS, 10_000, 500, 10_000);
const MODEL_MS = num(process.env.ROLE_TIMEOUT_MS, 45_000, 500, 45_000);
const RESULT_WITHIN_MS = 120_000; // task.md: every event gets its result within 2 minutes
const SPARE_MS = 15_000; // kept after the model for posting the result
const PARALLEL = 3;
// A result is sent again only after a failure that may pass (no reply, 5xx, 408, 429, a 200 that records nothing,
// or a redirect: it goes to the same address again and the redirect is never followed), with a growing pause: 8 tries
// over about 90 s. An ack the same way, 5 tries.
const RESULT_PAUSES_MS = [0, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000];
const ACK_PAUSES_MS = [0, 1_000, 3_000, 8_000, 20_000];
const passing = (status) => status === 0 || status >= 500 || status === 408 || status === 429 || status === 200 || (status >= 300 && status < 400);
const AFTER_CLOSE_READ_MS = 2_000; // the board is read this long after closesAt, past any clock error
// Loopback tests may shorten the two limits; the way they are applied stays the same.
const testMs = (name, normal) => (loopback && Number(process.env[name]) > 0 ? Number(process.env[name]) : normal);
const AFTER_CLOSE_LIMIT_MS = testMs('NIGHT_TEST_AFTER_CLOSE_MS', 15 * 60_000);
const MAX_NIGHT_MS = 90 * 60_000;
const NO_CLOSE_LIMIT_MS = testMs('NIGHT_TEST_NO_CLOSE_MS', 30 * 60_000);

let store;
try { store = openStore(desk, attempt); } catch (e) { refuse(e.message); }
const { state } = store;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${store.mask(line)}`);

let skew = 0; // course clock minus ours, from the Date header of its replies
const offsets = [];
/** The Date header holds whole seconds and a reply takes time: only quick replies count, measured at their middle,
 * and the middle value of the last seven. Under 2 s the clocks count as equal. */
function readClock(date, sentAt) {
  const received = Date.now();
  if (!date || !Number.isFinite(Date.parse(date)) || received - sentAt > 2_000 || loopback) return;
  offsets.push(Date.parse(date) + 500 - (sentAt + received) / 2);
  if (offsets.length > 7) offsets.shift();
  const middle = [...offsets].sort((a, b) => a - b)[Math.floor(offsets.length / 2)];
  skew = Math.abs(middle) > 2_000 ? middle : 0;
}
const courseNow = () => Date.now() + skew;

/** One call to the course. Never throws, never follows a redirect, records the reply and its Date header. */
async function call(method, path, body, { quiet = false, timeoutMs = REQUEST_MS } = {}) {
  const sentAt = Date.now();
  let out;
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      redirect: 'manual',
      headers: { authorization: `Bearer ${attempt}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    const date = res.headers.get('date');
    readClock(date, sentAt);
    out = { ok: res.status === 200 && json !== null, status: res.status, body: json, date, location: res.headers.get('location') };
    if (!out.ok) store.record({ kind: 'bad-reply', method, path, status: res.status, date, location: out.location ? '(redirect, not followed)' : undefined, text: text.slice(0, 500) });
    else if (!quiet) store.record({ kind: 'reply', method, path, status: res.status, date, sent: body, body: json });
  } catch (e) {
    out = { ok: false, status: 0, body: null };
    store.record({ kind: 'call-failed', method, path, error: String(e?.cause?.message ?? e?.message ?? e).slice(0, 200) });
  }
  if (!out.ok) say(`${method} ${path.split('?')[0]} -> ${out.status || 'no reply'}`);
  return out;
}

// ---- start, or take up a night that was already started (a restart never sends the claim or the window again) ----

let beatBoardMs = null;
let beatReplyMs = null;

async function readBoard() {
  const r = await call('GET', '/board');
  if (r.ok && Number.isFinite(r.body.beatEveryMs)) beatBoardMs = r.body.beatEveryMs;
  return r;
}
const roleNames = (roles) => (Array.isArray(roles) ? roles.map((r) => (typeof r === 'string' ? r : r?.role ?? r?.name ?? r?.id)).filter(Boolean) : []);

async function claimJob() {
  const board = await readBoard();
  if (!board.ok) refuse('the board cannot be read');
  const roles = roleNames(board.body.roles);
  if (roles.length && !roles.includes('night-desk')) refuse(`the board's roles do not name night-desk: ${roles.join(', ')}`);
  const taken = new Set((board.body.jobs ?? []).map((j) => j.id));
  const job = process.env.JOB ?? [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `night-desk/${n}`).find((id) => !taken.has(id));
  if (!job) refuse('the board lists night-desk/1 to 9 already');
  state.job = job;
  state.claim = 'sent';
  store.save(); // written before the send: a restart then knows a claim may be out
  const claim = await call('POST', '/board/claims', { job, role: 'night-desk' });
  if (!claim.ok) refuse(`the claim of ${job} did not succeed (${claim.status || 'no reply'})`);
  state.claim = 'ok';
  store.save();
}

if (state.claim === 'none') await claimJob();
else if (state.claim === 'sent') refuse(`a claim of ${state.job} was sent and no reply is on record: it cannot be told whether the job is ours. Read the board and decide`);
else {
  store.record({ kind: 'restart', job: state.job });
  say(`restart: ${state.job} is claimed already; nothing is claimed or started again`);
  await readBoard();
}

let beating = true;
let beatTimer = null;
function beatInterval() {
  const given = [beatBoardMs, beatReplyMs].filter((v) => Number.isFinite(v) && v > 0);
  return given.length ? Math.min(...given) : 20_000;
}
/** The next beat is timed from when this one was sent, and a hung request is dropped well before the interval ends. */
async function beat() {
  const sentAt = Date.now();
  const r = await call('POST', '/board/heartbeats', { job: state.job }, { quiet: true, timeoutMs: Math.min(REQUEST_MS, Math.max(Math.floor(beatInterval() / 3), 500)) });
  if (r.ok) {
    if (Number.isFinite(r.body.nextBeatInMs)) beatReplyMs = r.body.nextBeatInMs;
    store.record({ kind: 'beat', date: r.date, reply: r.body });
  }
  if (!beating) return;
  // Half of what the course allows; after a failed beat, sooner.
  const wait = Math.floor(beatInterval() / (r.ok ? 2 : 6)) - (Date.now() - sentAt);
  // nextBeatInMs counts down to the beat the course wants; early beats do not move beatAt. Never closer than
  // 1 s (or half the board interval, if that is shorter), so the end of a cycle is not a burst (night of 2026-11-27).
  const floor = Math.min(1000, Math.floor((beatBoardMs ?? 20_000) / 2));
  beatTimer = setTimeout(beat, Math.max(wait, r.ok ? floor : Math.min(400, floor)));
}
await beat();

function takeWindow(w) {
  if (w?.opensAt) state.opensAt = w.opensAt;
  if (w?.closesAt !== undefined) state.closesAt = w.closesAt;
}
if (state.window === 'none') {
  state.window = 'sent';
  store.save();
  const night = await call('POST', '/events/window');
  if (!night.ok) refuse(`the night did not start (${night.status || 'no reply'})`);
  takeWindow(night.body);
  state.window = 'ok';
  store.save();
} else if (state.window === 'sent') {
  const r = await call('GET', `/events?after=${encodeURIComponent(state.cursor)}&job=${encodeURIComponent(state.job)}`);
  if (!r.ok || !r.body.closesAt) refuse('the window was sent and neither a reply nor the events show the night: read the board and decide');
  takeWindow(r.body);
  state.window = 'ok';
  store.save();
}
say(`night: ${state.opensAt} -> ${state.closesAt} · job ${state.job}`);

const closesAt = () => parseTime(state.closesAt);
function hardLimit() {
  const started = Date.parse(state.startedAt);
  const close = closesAt();
  return close === null ? started + NO_CLOSE_LIMIT_MS : Math.min(close + AFTER_CLOSE_LIMIT_MS, started + MAX_NIGHT_MS);
}
if (closesAt() === null) say('closesAt is not a time: the poller stops 30 min after its start at the latest; the release file then ends it after one board read');

// ---- one event ----

const events = state.events;
const cancelled = () => new Set(Object.values(events).filter((r) => r.type === 'booking.cancelled' && r.change).map((r) => r.booking));
const running = new Set(); // ids whose model run is going or queued
const queue = [];
let active = 0;

function settle(id, decision, extra = {}) {
  const r = events[id];
  Object.assign(r, { result: decision.status, change: decision.change ?? null, booking: decision.booking ?? r.booking, why: decision.why, decidedAt: new Date().toISOString(), ...extra });
  store.writeOutputs(); // the change is on disk before its result goes out
  store.save();
  store.record({ kind: 'decided', id, result: r.result, booking: r.booking, change: r.change, why: r.why, guestKind: r.guestKind, failure: r.failure });
}

const sending = new Set();
const STATUSES = ['applied', 'conflict', 'parked'];
// Attempt 7 (2026-11-28, on the owner's word): a redelivery with the same id and content is the same piece of
// work, so the course is told the result once. Run 6 was not accepted with the hint "How many times did your desk tell
// the course it applied that event?": seq 3 and seq 7 had each got a second `applied`. Such a delivery is ackOnly.
const wantsResult = (r, d) => Boolean(r.result) && !d.ackOnly && !d.stored && !d.gaveUp;
const told = (r) => Object.values(r.deliveries).some((x) => x.stored);
// Never ack an event whose result the course does not have: only a stored one, or one acked early (ackWithinMs).
// An ackOnly delivery is acked once the course has the event's one result.
const wantsAck = (d, r) => (Boolean(d.stored) || d.ackFirst || (d.ackOnly && told(r))) && !d.acked && d.ackTries < ACK_PAUSES_MS.length;

/** Posts the saved result and the ack of every delivery that still lacks one and is due. */
async function flush(id) {
  if (sending.has(id)) return;
  sending.add(id);
  try {
    const r = events[id];
    for (const d of Object.values(r.deliveries)) {
      if (wantsResult(r, d) && Date.now() >= (d.nextPostAt ?? 0)) {
        d.postTries += 1;
        const status = d.override ?? r.result;
        const reply = await call('POST', '/events/results', { id, result: { status } });
        if (reply.ok && reply.body.status === 'recorded') {
          d.stored = reply.body.stored ?? true;
          const kept = typeof d.stored === 'string' ? d.stored : d.stored?.status;
          if (STATUSES.includes(kept) && kept !== status) {
            r.mismatch = `the course keeps ${kept}, the desk sent ${status}`;
            store.record({ kind: 'mismatch', id, sent: status, kept });
            say(`${id}: ${r.mismatch}`);
          }
          delete r.unstored;
          const at = parseTime(r.at);
          const lateMs = at !== null && reply.date ? Date.parse(reply.date) - at : null;
          store.record({ kind: 'stored', id, stored: d.stored, at: r.at, date: reply.date, courseMs: lateMs, ourMs: at === null ? null : courseNow() - at });
          say(`${id}: ${status} stored`);
        } else if (!passing(reply.status) || d.postTries >= RESULT_PAUSES_MS.length) {
          d.gaveUp = true; // a refusal is not sent again; the event stays unacked and its booking waits for the owner
          r.unstored = `the result was not stored (last reply: ${reply.status || 'none'}, ${d.postTries} tries)`;
          store.record({ kind: 'unstored', id, why: r.unstored });
          say(`${id}: ${r.unstored}`);
        } else d.nextPostAt = Date.now() + RESULT_PAUSES_MS[d.postTries];
        store.writeOutputs();
        store.save();
      }
      if (wantsAck(d, r) && Date.now() >= (d.nextAckAt ?? 0)) {
        d.ackTries += 1;
        const reply = await call('POST', '/events/ack', { ids: [id] });
        if (reply.ok) d.acked = true;
        else d.nextAckAt = Date.now() + (ACK_PAUSES_MS[d.ackTries] ?? 0);
        store.save();
      }
    }
  } finally {
    sending.delete(id);
  }
}

const deadlineOf = (r) => (parseTime(r.at) ?? Date.parse(r.receivedAt) + skew) + RESULT_WITHIN_MS;

async function askModel(id) {
  const r = events[id];
  let out = null;
  for (let go = 1; go <= 2; go++) {
    const budget = Math.min(MODEL_MS, deadlineOf(r) - courseNow() - SPARE_MS);
    if (budget < (go === 1 ? 1_000 : 10_000)) break;
    store.record({ kind: 'role-start', id, go, budgetMs: budget });
    out = await runRole({ here, inbox: store.file('inbox'), id: `${id}#${go}#${process.pid}`, event: r.event, timeoutMs: budget, onStart: (pid) => { r.rolePid = pid; store.save(); } });
    delete r.rolePid;
    store.record({ kind: 'role-end', id, go, ms: out.ms, exit: out.exit, answer: out.answer, held: out.held ?? undefined, why: out.why, output: out.answer ? undefined : out.tail });
    if (out.answer) break;
  }
  if (out?.answer) {
    settle(id, { status: GUEST_STATUS[out.answer.kind], change: null, booking: r.booking, why: `guest message: ${out.answer.kind}` }, { guestKind: out.answer.kind, reason: out.answer.reason });
  } else {
    // The desk's own rule: no answer means the owner must look. No change is recorded.
    settle(id, { status: 'parked', change: null, booking: r.booking, why: 'parked by the desk: no model answer' }, { guestKind: 'unclear', failure: out?.why ?? 'no time left for the model' });
  }
  await flush(id);
}

function pump() {
  while (active < PARALLEL && queue.length) {
    const id = queue.shift();
    active += 1;
    askModel(id)
      .catch((e) => {
        store.record({ kind: 'error', id, error: String(e?.stack ?? e).slice(0, 500) });
        if (!events[id].result) settle(id, { status: 'parked', change: null, booking: events[id].booking, why: 'parked by the desk: the model run failed' }, { guestKind: 'unclear', failure: `error: ${String(e?.message ?? e).slice(0, 200)}` });
        return flush(id);
      })
      .finally(() => { active -= 1; running.delete(id); pump(); });
  }
}

function startWork(id) {
  const r = events[id];
  if (r.result || running.has(id)) return;
  const decision = decide(r.event, { cancelled: cancelled() });
  if (decision.needsModel) {
    r.booking = decision.booking;
    running.add(id);
    queue.push(id);
    pump();
  } else {
    settle(id, decision);
    void flush(id);
  }
}

/** One event as the course sent it: new, a redelivery, or the same id with other content. */
function intake(event, ackWithinMs) {
  if (typeof event?.id !== 'string' || !event.id) {
    store.record({ kind: 'event-without-id', event });
    say('an event has no id: it cannot be acked or answered. It is on record for the owner');
    return;
  }
  const id = event.id;
  const hash = contentHash(event);
  const key = deliveryKey(event);
  if (!Number.isInteger(event.seq) || event.seq < 0) store.record({ kind: 'bad-seq', id, seq: event.seq });
  const fresh = { stored: false, acked: false, postTries: 0, ackTries: 0, ackFirst: false, gaveUp: false, override: null };
  let r = events[id];
  if (!r) {
    r = events[id] = { hash, type: event.type, at: event.at, receivedAt: new Date().toISOString(), event, booking: null, result: null, change: null, deliveries: { [key]: fresh } };
    // The ack goes first only when the course would send the event again before the model could be done.
    const rounds = 1 + Math.floor((active + queue.length) / PARALLEL); // waiting for a free place counts too
    if (event.type === 'guest.message' && Number.isFinite(ackWithinMs) && ackWithinMs < rounds * MODEL_MS + 10_000) fresh.ackFirst = true;
    store.save();
    store.writeOutputs();
    store.record({ kind: 'event', id, event, ackWithinMs });
    say(`event ${event.seq}: ${event.type} ${id}`);
    startWork(id);
    if (fresh.ackFirst) void flush(id);
    return;
  }
  if (r.hash !== hash) {
    store.record({ kind: 'changed-content', id, event, note: 'no new change; this delivery is parked for the owner' });
    r.deliveries[key] ??= { ...fresh };
    r.deliveries[key].override = 'parked';
    r.failure = 'the course sent the same id with other content';
    r.changedContent = true;
    store.writeOutputs();
    store.save();
    void flush(id);
    return;
  }
  const known = r.deliveries[key];
  if (!known) {
    store.record({ kind: 'redelivery', id, delivery: event.delivery, note: 'same content: ack only, no second result' });
    r.deliveries[key] = { ...fresh, ackOnly: true, ackFirst: Object.values(r.deliveries).some((d) => d.ackFirst) };
    store.save();
  } else if (!known.stored) {
    Object.assign(known, { gaveUp: false, postTries: 0, nextPostAt: 0 }); // the course asks again: try again
  } else if (!known.acked) Object.assign(known, { ackTries: 0, nextAckAt: 0 });
  if (!r.result) startWork(id); // an event that never got its decision is taken up again
  void flush(id);
}

// ---- the loop ----

// A model run that outlived a crashed poller is stopped first: it would spend requests and answer into the void.
for (const r of Object.values(events)) {
  if (r.rolePid) {
    if (killRoleGroup(r.rolePid)) store.record({ kind: 'orphan-role-stopped', pid: r.rolePid });
    delete r.rolePid;
  }
}
// Events saved before a crash and not finished are taken up again.
for (const id of Object.keys(events)) if (!events[id].result) startWork(id);

let cursor = state.cursor;
const unsent = (r) => Object.values(r.deliveries).some((d) => wantsResult(r, d) || wantsAck(d, r));
const busy = () => active > 0 || queue.length > 0 || sending.size > 0 || Object.values(events).some((r) => !r.result || unsent(r));

async function finish(code, how) {
  beating = false;
  clearTimeout(beatTimer);
  store.writeOutputs();
  store.writeSummary(code === 0, how);
  store.record({ kind: 'end', how, code });
  say(`${how}. Summary: host-desk/night/summary.json`);
  process.exit(code);
}

while (true) {
  const page = await call('GET', `/events?after=${encodeURIComponent(cursor)}&job=${encodeURIComponent(state.job)}`, undefined, { quiet: true });
  if (page.ok) {
    const list = Array.isArray(page.body.events) ? page.body.events : [];
    if (state.closesAt === null || state.closesAt === undefined) takeWindow(page.body);
    if (list.length) store.record({ kind: 'page', after: cursor, cursor: page.body.cursor, count: list.length, ackWithinMs: page.body.ackWithinMs, date: page.date });
    for (const event of list) intake(event, page.body.ackWithinMs);
    if (page.body.cursor !== undefined && page.body.cursor !== null) cursor = String(page.body.cursor);
  }
  // Posts run beside the pull: a slow course must not stop new events from coming in.
  for (const id of Object.keys(events)) if (unsent(events[id])) void flush(id).catch((e) => store.record({ kind: 'error', id, error: String(e?.stack ?? e).slice(0, 500) }));
  // The saved cursor moves only when nothing before it is open: after a crash the same events come again.
  if (!busy() && state.cursor !== cursor) {
    state.cursor = cursor;
    store.save();
  }

  const close = closesAt();
  // With no usable closesAt the release file asks for the board read, so that the night can still end cleanly.
  const due = close !== null ? courseNow() > close + AFTER_CLOSE_READ_MS : store.has('release');
  if (!state.boardAfterClose && due) {
    const board = await readBoard();
    if (board.ok) {
      const mine = (board.body.jobs ?? []).find((j) => j.id === state.job);
      store.record({ kind: 'board-after-close', job: mine ?? null, date: board.date, closesAt: state.closesAt });
      say(`board after close: ${state.job} is ${mine?.state ?? 'not listed'}`);
      state.boardAfterClose = true;
      store.save();
      store.writeSummary(false, 'closed, waiting for the release');
    }
  }
  if (state.boardAfterClose && store.has('release') && !busy()) await finish(0, 'The night is over and released');
  if (Date.now() > hardLimit()) await finish(3, 'Hard time limit reached');
  await sleep(PULL_MS);
}
