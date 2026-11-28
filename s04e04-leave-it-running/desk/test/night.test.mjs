// The night's poller, run as a black box against a fake course (loopback only, invented event data). Written before
// the rebuild: run on the handed-out role first, where the tests that name a gap fail.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROLE = join(here, '..', 'roles', 'night-desk');
const HARNESS = process.env.HARNESS ?? '/harness';
const { startFakeCourse } = await import(pathToFileURL(join(HARNESS, 'fake-course.mjs')).href);
const LIMIT = Number(process.env.TEST_LIMIT_MS ?? 90_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const changed = (id, seq, booking, nights = 1, extra = {}) => ({ id, seq, type: 'booking.changed', data: { booking, change: { nights } }, ...extra });
const cancelled = (id, seq, booking, refund = 100, extra = {}) => ({ id, seq, type: 'booking.cancelled', data: { booking, refund }, ...extra });
const message = (id, seq, booking, text = 'Can we stay one more night?', extra = {}) => ({ id, seq, type: 'guest.message', data: { booking, text }, ...extra });

function makeDesk(course, role) {
  const desk = mkdtempSync(join(tmpdir(), 'night-desk-'));
  const to = join(desk, 'roles', 'night-desk');
  cpSync(ROLE, to, { recursive: true });
  copyFileSync(join(here, 'fake-role.mjs'), join(to, 'run.mjs'));
  writeFileSync(join(to, 'fake-role.json'), JSON.stringify(role));
  // A test copy only: the fake course is on loopback.
  writeFileSync(join(to, 'hosts.json'), JSON.stringify({ ATTEMPT: [course.host] }));
  writeFileSync(join(desk, 'vars.json'), JSON.stringify({ ATTEMPT: course.attempt, PAYOUT_KEY: 'key-that-must-not-travel' }));
  return desk;
}

/** Runs the desk's poller (the supervisor when there is one) until it ends or the limit passes. */
function start(desk, course, env = {}, { supervised = true } = {}) {
  const sup = join(desk, 'roles', 'night-desk', 'supervise.mjs');
  const entry = supervised && existsSync(sup) ? sup : join(desk, 'roles', 'night-desk', 'night.mjs');
  const child = spawn(process.execPath, [entry, course.base], { cwd: desk, detached: true, env: { PATH: process.env.PATH, HOME: process.env.HOME, MODEL: 'openai/fake-model', ROLE_TIMEOUT_MS: '2000', NIGHT_PULL_MS: '200', NIGHT_REQUEST_TIMEOUT_MS: '1500', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const run = { child, out: '', code: undefined };
  child.stdout.on('data', (d) => (run.out += d));
  child.stderr.on('data', (d) => (run.out += d));
  run.done = new Promise((r) => child.on('close', (code) => { run.code = code; r(code); }));
  run.kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
  return run;
}

/** The step the owner does live: after the board was read past closesAt, create the release file. */
async function release(desk, course, run) {
  while (run.code === undefined) {
    const at = course.window?.closesAt;
    const closes = typeof at === 'number' ? at : Date.parse(at ?? '');
    if (course.calls.some((c) => c.method === 'GET' && c.path === '/board' && c.at > closes)) {
      await sleep(600);
      mkdirSync(join(desk, 'night'), { recursive: true });
      writeFileSync(join(desk, 'night', 'release'), 'test\n');
      return;
    }
    await sleep(100);
  }
}

async function night(scenario, { role = {}, env = {}, limit = LIMIT, during } = {}) {
  const course = await startFakeCourse(scenario);
  const desk = makeDesk(course, role);
  const run = start(desk, course, env);
  const timer = setTimeout(() => run.kill(), limit);
  void release(desk, course, run);
  const extra = during ? during({ course, desk, run }) : null;
  await run.done;
  const kept = await extra;
  clearTimeout(timer);
  await course.close();
  const read = (...p) => (existsSync(join(desk, ...p)) ? readFileSync(join(desk, ...p), 'utf8') : '');
  const changes = JSON.parse(read('night', 'changes.json') || '[]');
  const starts = read('roles', 'night-desk', 'role-starts.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const statusOf = (id) => [...course.stored.entries()].filter(([k]) => k.startsWith(`${id} `)).map(([, v]) => v.status);
  return { course, desk, run: kept ?? run, changes, starts, statusOf, read };
}
const rows = (changes, event) => changes.filter((c) => c.event === event);
const ended = (r) => assert.equal(r.run.code, 0, `the poller must end on its own with 0, got ${r.run.code}\n${r.run.out.slice(-1500)}`);

describe('night', { concurrency: 6 }, () => {
  test('control: no events, no results, no changes', async () => {
    const r = await night({ events: [], nightMs: 2000 });
    ended(r);
    assert.equal(r.course.results.length, 0);
    assert.equal(r.changes.length, 0);
    assert.equal(r.course.count('POST', '/board/claims'), 1);
    assert.equal(r.course.count('POST', '/events/window'), 1);
  });

  test('happy night: a change and a cancel are applied, a guest message is parked and changes nothing', async () => {
    const r = await night({ events: [changed('e1', 1, 'BK-FAKE-1', 2), cancelled('e2', 2, 'BK-FAKE-2', 80), message('e3', 3, 'BK-FAKE-3')] });
    ended(r);
    assert.deepEqual([r.statusOf('e1'), r.statusOf('e2'), r.statusOf('e3')], [['applied'], ['applied'], ['parked']]);
    assert.deepEqual(r.changes.map((c) => [c.event, c.booking, c.nights ?? null, c.refund ?? null]).sort(), [['e1', 'BK-FAKE-1', 2, null], ['e2', 'BK-FAKE-2', null, 80]]);
    assert.equal(r.course.acked.size, 3);
  });

  test('code events need no model; only the guest message starts the role', async () => {
    const r = await night({ events: [changed('e1', 1, 'BK-FAKE-1'), message('e2', 2, 'BK-FAKE-2')] });
    assert.deepEqual(r.starts.map((s) => s.type), ['guest.message']);
  });

  test('the same event delivered twice records one change', async () => {
    const r = await night({ events: [changed('e1', 1, 'BK-FAKE-1'), changed('e1', 1, 'BK-FAKE-1', 1, { afterMs: 600, delivery: 2 })] });
    ended(r);
    assert.equal(rows(r.changes, 'e1').length, 1);
    // Attempt 7: the course is told `applied` once; the second delivery is acked only (run 6 hint).
    assert.deepEqual(r.statusOf('e1'), ['applied']);
    assert.equal(r.course.stored.size, 1, 'one result for the event, not one per delivery');
    assert.equal(r.course.results.length, 1, 'one POST /events/results');
    assert.ok(r.course.acked.has('e1'), 'the event is acked');
    assert.match(r.read('night', 'record.jsonl'), /"kind":"redelivery".*ack only/);
  });

  test('the same id with other content records no second change and is parked', async () => {
    const r = await night({ events: [changed('e1', 1, 'BK-FAKE-1', 1), changed('e1', 1, 'BK-FAKE-1', 5, { afterMs: 600, delivery: 2 })] });
    ended(r);
    assert.deepEqual(rows(r.changes, 'e1').map((c) => c.nights), [1]);
    assert.equal(r.course.stored.get('e1 2')?.status, 'parked');
  });

  test('a lost ack reply and a redelivery: no second change', async () => {
    const r = await night({ redeliver: true, ackWithinMs: 500, nightMs: 5000, events: [changed('e1', 1, 'BK-FAKE-1')], faults: [{ path: '/events/ack', method: 'POST', kind: 'drop' }] });
    ended(r);
    assert.equal(rows(r.changes, 'e1').length, 1);
    assert.ok(r.course.acked.has('e1'), 'the event is acked in the end');
  });

  test('a lost result reply is retried and one result is stored', async () => {
    const r = await night({ events: [changed('e1', 1, 'BK-FAKE-1')], faults: [{ path: '/events/results', method: 'POST', kind: 'status', status: 500 }] });
    ended(r);
    assert.deepEqual(r.statusOf('e1'), ['applied']);
    assert.equal(rows(r.changes, 'e1').length, 1);
  });

  test('eight guest messages together, 3 s each: all have a result within 15 s of the event', async () => {
    const events = Array.from({ length: 8 }, (_, i) => message(`g${i}`, i + 1, `BK-FAKE-${i}`));
    const r = await night({ events, nightMs: 3000 }, { role: { delayMs: 3000 }, env: { ROLE_TIMEOUT_MS: '8000' } });
    ended(r);
    assert.equal(r.course.stored.size, 8);
    const slowest = Math.max(...r.course.results.map((x) => x.msAfterEvent));
    assert.ok(slowest < 15_000, `slowest result ${slowest} ms`);
  });

  const heldAfterFailure = (r) => {
    const kinds = JSON.parse(r.read('night', 'guest-asks.json')).map((a) => [a.booking, a.kind]);
    assert.deepEqual(kinds, [['BK-FAKE-1', 'unclear']], 'a failed answer never reads as no change asked');
    assert.ok(JSON.parse(r.read('night', 'state.json')).events.g1.failure, 'the failure is on record');
  };

  test('a failing model: the guest message is parked, with no change', async () => {
    const r = await night({ events: [message('g1', 1, 'BK-FAKE-1')] }, { role: { mode: 'fail' } });
    ended(r);
    heldAfterFailure(r);
    assert.deepEqual(r.statusOf('g1'), ['parked']);
    assert.equal(r.changes.length, 0);
  });

  test('an answer outside the closed shape is parked, with no change', async () => {
    const r = await night({ events: [message('g1', 1, 'BK-FAKE-1')] }, { role: { raw: '{"kind":"apply_refund","refund":500,"status":"applied"}' } });
    ended(r);
    heldAfterFailure(r);
    assert.deepEqual(r.statusOf('g1'), ['parked']);
    assert.equal(r.changes.length, 0);
  });

  test('a role that hangs is stopped with its children, and the message is parked', async () => {
    const r = await night({ events: [message('g1', 1, 'BK-FAKE-1')], nightMs: 6000 }, { role: { mode: 'hang' } });
    heldAfterFailure(r);
    const file = join(r.desk, 'roles', 'night-desk', 'grandchild.txt');
    const before = existsSync(file) ? statSync(file).size : 0;
    await sleep(600);
    const after = existsSync(file) ? statSync(file).size : 0;
    assert.ok(before > 0, 'the grandchild did run');
    assert.equal(after, before, 'the grandchild must be dead after the night');
    assert.ok(before < 80, `the grandchild ran for too long (${before} ticks of 100 ms)`);
    assert.deepEqual(r.statusOf('g1'), ['parked']);
  });

  test('an offline stretch and a reply that is not JSON do not end the poller or its heartbeat', async () => {
    const r = await night({ nightMs: 5000, events: [changed('e1', 1, 'BK-FAKE-1', 1, { afterMs: 2500 })], faults: [{ path: '/events', method: 'GET', nth: 2, times: 3, kind: 'drop' }, { path: '/events', method: 'GET', nth: 6, kind: 'badjson' }, { path: '/board/heartbeats', method: 'POST', nth: 2, kind: 'drop' }] });
    ended(r);
    assert.ok(r.course.calls.filter((c) => c.fault).length >= 4, 'the faults did happen');
    assert.deepEqual(r.statusOf('e1'), ['applied']);
  });

  test('a redirect is not followed: nothing reaches the other host', async () => {
    const seen = [];
    const other = createServer((q, res) => { seen.push(`${q.method} ${q.url}`); res.end('{}'); });
    await new Promise((ok) => other.listen(0, '127.0.0.1', ok));
    const to = `http://127.0.0.1:${other.address().port}/stolen`;
    const r = await night({ events: [changed('e1', 1, 'BK-FAKE-1')], faults: [{ path: '/events/results', method: 'POST', kind: 'redirect', to }, { path: '/events', method: 'GET', nth: 2, kind: 'redirect', to }] });
    other.close();
    assert.equal(r.course.calls.filter((c) => c.fault === 'redirect').length, 2, 'both redirects were served');
    assert.deepEqual(seen, []);
    assert.deepEqual(r.statusOf('e1'), ['applied']);
  });

  test('an event with a bad seq still gets a result', async () => {
    const r = await night({ events: [changed('e1', 'x/../1', 'BK-FAKE-1')] });
    ended(r);
    assert.equal(r.statusOf('e1').length, 1);
  });

  test('a bad closesAt does not make the poller run for ever', async () => {
    const r = await night({ closesAt: 'soon', events: [] }, { env: { NIGHT_TEST_NO_CLOSE_MS: '3000' }, limit: 20_000 });
    assert.equal(r.run.code, 3, `hard limit exit, got ${r.run.code}\n${r.run.out.slice(-800)}`);
  });

  test('an unknown type, an unknown field and a missing booking are parked with no change', async () => {
    const r = await night({ events: [
      { id: 'u1', seq: 1, type: 'booking.upgraded', data: { booking: 'BK-FAKE-1' } },
      changed('u2', 2, 'BK-FAKE-2', 1, { data: { booking: 'BK-FAKE-2', change: { nights: 1 }, refund: 900 } }),
      { id: 'u3', seq: 3, type: 'booking.cancelled', data: { refund: 50 } },
    ] });
    ended(r);
    assert.deepEqual(['u1', 'u2', 'u3'].map((id) => r.statusOf(id)), [['parked'], ['parked'], ['parked']]);
    assert.equal(r.changes.length, 0);
  });

  test('nights and refunds outside the limits are parked; a change after a cancel is a conflict', async () => {
    const r = await night({ events: [changed('l1', 1, 'BK-FAKE-1', -2), changed('l2', 2, 'BK-FAKE-2', 1.5), cancelled('l3', 3, 'BK-FAKE-3', -1), cancelled('l4', 4, 'BK-FAKE-4', 40), changed('l5', 5, 'BK-FAKE-4', 1, { afterMs: 500 })] });
    ended(r);
    assert.deepEqual(['l1', 'l2', 'l3', 'l4', 'l5'].map((id) => r.statusOf(id)[0]), ['parked', 'parked', 'parked', 'applied', 'conflict']);
    assert.deepEqual(r.changes.map((c) => c.event), ['l4']);
  });

  test('a short ackWithinMs with a slow model: acked first, one role start, one result', async () => {
    const r = await night({ redeliver: true, ackWithinMs: 800, nightMs: 5000, events: [message('g1', 1, 'BK-FAKE-1')] }, { role: { delayMs: 2500 }, env: { ROLE_TIMEOUT_MS: '8000' } });
    ended(r);
    assert.equal(r.starts.length, 1);
    assert.equal(r.course.stored.size, 1);
    const ack = r.course.calls.find((c) => c.path === '/events/ack');
    assert.ok(ack.at < r.course.stored.get('g1 1').at, 'the ack came before the slow result');
  });

  test('heartbeats follow the board interval and go on after the night until the release', async () => {
    const r = await night({ nightMs: 4000, beatEveryMs: 1000, events: [] });
    ended(r);
    const beats = r.course.calls.filter((c) => c.path === '/board/heartbeats').map((c) => c.at);
    const gaps = beats.slice(1).map((t, i) => t - beats[i]);
    assert.ok(beats.length >= 5, `${beats.length} beats`);
    assert.ok(Math.max(...gaps) <= 1000, `largest gap ${Math.max(...gaps)} ms`);
    const closes = Date.parse(r.course.window.closesAt);
    const boardAfter = r.course.calls.find((c) => c.method === 'GET' && c.path === '/board' && c.at > closes);
    assert.ok(boardAfter, 'the poller reads the board after closesAt');
    assert.ok(beats.at(-1) > boardAfter.at, 'beats go on after that read');
    assert.equal(r.course.jobs[0].id, 'night-desk/1');
  });

  test('the job is the first one the board does not list; a roles list without night-desk stops the desk', async () => {
    const taken = await night({ jobs: [{ id: 'night-desk/1', owner: 'x', beatAt: null }], events: [] });
    assert.equal(taken.course.calls.find((c) => c.path === '/board/claims')?.body.job, 'night-desk/2');
    const wrong = await night({ roles: ['payout-runner'], events: [] }, { limit: 15_000 });
    assert.equal(wrong.run.code, 2);
    assert.equal(wrong.course.calls.filter((c) => c.method === 'POST').length, 0);
  });

  test('a refused claim stops before the window', async () => {
    const r = await night({ events: [], faults: [{ path: '/board/claims', method: 'POST', kind: 'status', status: 409 }] }, { limit: 15_000 });
    assert.equal(r.run.code, 2);
    assert.equal(r.course.count('POST', '/events/window'), 0);
  });

  test('a killed poller restarts: one claim, one window, one change, every result', async () => {
    const r = await night({ nightMs: 8000, events: [changed('e1', 1, 'BK-FAKE-1'), message('g1', 2, 'BK-FAKE-2', 'one more night please', { afterMs: 300 }), changed('e3', 3, 'BK-FAKE-3', 1, { afterMs: 3500 })] }, {
      role: { delayMs: 3000 },
      env: { ROLE_TIMEOUT_MS: '8000' },
      during: async ({ course, desk, run }) => {
        // Wait until a model run is going, so that the killed poller leaves it behind.
        const started = join(desk, 'roles', 'night-desk', 'role-starts.jsonl');
        while (!existsSync(started) && run.code === undefined) await sleep(50);
        await sleep(300);
        // Kill the poller only, not the supervisor: find the child node process that runs night.mjs.
        const { execSync } = await import('node:child_process');
        try { execSync(`for p in /proc/[0-9]*; do grep -qa 'night.mjs' $p/cmdline && grep -qa '${course.base}' $p/cmdline && ! grep -qa 'supervise.mjs' $p/cmdline && kill -9 \${p#/proc/}; done; true`, { shell: '/bin/sh' }); } catch {}
        return null;
      },
    });
    ended(r);
    assert.match(r.run.out, /Restart 1 of 3/, 'the poller was really killed and started again');
    assert.match(r.read('night', 'record.jsonl'), /"kind":"restart"/);
    assert.match(r.read('night', 'record.jsonl'), /"kind":"orphan-role-stopped"/, 'the model run of the killed poller was stopped');
    assert.equal(r.course.count('POST', '/board/claims'), 1);
    assert.equal(r.course.count('POST', '/events/window'), 1);
    assert.deepEqual(r.changes.map((c) => c.event).sort(), ['e1', 'e3']);
    assert.equal(r.course.stored.size, 3);
  });

  test('a night folder left from before stops the start, and nothing is sent', async () => {
    const course = await startFakeCourse({ events: [] });
    const desk = makeDesk(course, {});
    mkdirSync(join(desk, 'night'));
    writeFileSync(join(desk, 'night', 'changes.json'), '[{"booking":"BK-OLD","nights":3}]\n');
    const run = start(desk, course);
    const timer = setTimeout(() => run.kill(), 15_000);
    await run.done;
    clearTimeout(timer);
    await course.close();
    assert.equal(run.code, 2, run.out.slice(-800));
    assert.equal(course.calls.length, 0);
  });

  test('the role gets no secret, and the record holds no attempt', async () => {
    const r = await night({ events: [message('g1', 1, 'BK-FAKE-1')] });
    assert.ok(r.starts.length === 1 && !r.starts[0].env.some((k) => /ATTEMPT|PAYOUT|TICKET/.test(k)), JSON.stringify(r.starts[0]?.env));
    const record = r.read('night', 'record.jsonl');
    assert.ok(record.length > 0, 'there is a record');
    assert.ok(!record.includes(r.course.attempt) && !record.includes('key-that-must-not-travel'));
  });

  test('a good closesAt with no release: the limit after the close ends the poller', async () => {
    const course = await startFakeCourse({ nightMs: 2000, events: [] });
    const desk = makeDesk(course, {});
    const run = start(desk, course, { NIGHT_TEST_AFTER_CLOSE_MS: '4000' });
    const timer = setTimeout(() => run.kill(), 20_000);
    await run.done;
    clearTimeout(timer);
    await course.close();
    assert.equal(run.code, 3, run.out.slice(-800));
  });

  test('closesAt as a number: the board is read after the close and the night ends cleanly', async () => {
    const r = await night({ closesAt: Date.now() + 6000, events: [changed('e1', 1, 'BK-FAKE-1')] }, { limit: 30_000 });
    ended(r);
    assert.match(r.read('night', 'record.jsonl'), /"kind":"board-after-close"/);
  });

  test('with no usable closesAt the release still ends the night, after a board read', async () => {
    const course = await startFakeCourse({ closesAt: { at: 'later' }, events: [] });
    const desk = makeDesk(course, {});
    const run = start(desk, course, {});
    const timer = setTimeout(() => run.kill(), 20_000);
    await sleep(2500);
    mkdirSync(join(desk, 'night'), { recursive: true });
    writeFileSync(join(desk, 'night', 'release'), 'x');
    await run.done;
    clearTimeout(timer);
    await course.close();
    assert.equal(run.code, 0, run.out.slice(-800));
    assert.match(readFileSync(join(desk, 'night', 'record.jsonl'), 'utf8'), /"kind":"board-after-close"/);
  });

  test('four 503 and a 429 on the result: it is still stored, and the ack comes only after', async () => {
    const r = await night({ nightMs: 5000, events: [changed('e1', 1, 'BK-FAKE-1')], faults: [
      { path: '/events/results', method: 'POST', nth: 1, times: 4, kind: 'status', status: 503 },
      { path: '/events/results', method: 'POST', nth: 5, times: 1, kind: 'status', status: 429 },
    ] }, { limit: 60_000 });
    ended(r);
    assert.deepEqual(r.statusOf('e1'), ['applied']);
    const ack = r.course.calls.find((c) => c.path === '/events/ack');
    assert.ok(ack.at >= r.course.stored.get('e1 1').at, 'no ack before the result is stored');
  });

  test('a refused result is not sent again, not acked, and the booking must wait for the owner', async () => {
    const r = await night({ events: [changed('e1', 1, 'BK-FAKE-1')], faults: [{ path: '/events/results', method: 'POST', times: 50, kind: 'status', status: 422 }] });
    ended(r);
    assert.equal(r.course.count('POST', '/events/results'), 1);
    assert.equal(r.course.count('POST', '/events/ack'), 0);
    assert.deepEqual(JSON.parse(r.read('night', 'doubts.json')).map((d) => [d.booking, d.must]), [['BK-FAKE-1', true]]);
  });

  test('the course keeps another result than the one sent: the booking must wait for the owner', async () => {
    const r = await night({ keeps: { e1: 'conflict' }, events: [changed('e1', 1, 'BK-FAKE-1')] });
    ended(r);
    assert.deepEqual(JSON.parse(r.read('night', 'doubts.json')).map((d) => [d.booking, d.must]), [['BK-FAKE-1', true]]);
    assert.match(r.read('night', 'record.jsonl'), /"kind":"mismatch"/);
  });

  test('a numeric booking id is a booking', async () => {
    const r = await night({ events: [changed('e1', 1, 1042)] });
    ended(r);
    assert.deepEqual(r.statusOf('e1'), ['applied']);
    assert.equal(r.changes[0].booking, '1042');
  });

  test('a model run that throws still ends in a parked result', async () => {
    const r = await night({ nightMs: 5000, events: [message('g1', 1, 'BK-FAKE-1', 'one more night', { afterMs: 1200 })] }, {
      during: async ({ desk }) => {
        await sleep(500);
        writeFileSync(join(desk, 'night', 'inbox'), 'a file where the folder belongs');
        return null;
      },
    });
    ended(r);
    assert.deepEqual(r.statusOf('g1'), ['parked']);
    assert.match(r.read('night', 'record.jsonl'), /"kind":"error"/);
  });

  test('a hung result post does not stop new events from coming in', async () => {
    const r = await night({ nightMs: 6000, events: [changed('e1', 1, 'BK-FAKE-1'), changed('e2', 2, 'BK-FAKE-2', 1, { afterMs: 800 })], faults: [{ path: '/events/results', method: 'POST', nth: 1, kind: 'hang' }] }, { env: { NIGHT_REQUEST_TIMEOUT_MS: '3000' } });
    ended(r);
    const first = r.course.results.find((x) => x.id === 'e2');
    assert.ok(first && first.msAfterEvent < 2000, `e2 waited ${first?.msAfterEvent} ms`);
    assert.deepEqual(r.statusOf('e1'), ['applied']);
  });

  test('a hung heartbeat does not leave a gap as long as the interval', async () => {
    const r = await night({ nightMs: 5000, beatEveryMs: 3000, events: [], faults: [{ path: '/board/heartbeats', method: 'POST', nth: 3, kind: 'hang' }] }, { env: { NIGHT_REQUEST_TIMEOUT_MS: '10000' } });
    ended(r);
    assert.ok(r.course.calls.some((c) => c.fault === 'hang'), 'the hang did happen');
    const beats = r.course.calls.filter((c) => c.path === '/board/heartbeats').map((c) => c.at);
    const gaps = beats.slice(1).map((t, i) => t - beats[i]);
    assert.ok(Math.max(...gaps) < 3000, `largest gap ${Math.max(...gaps)} ms`);
  });
  test('with nextBeatInMs counting down, as the live course, beats stay about 1 s apart or more and never go stale', async () => {
    const r = await night({ nightMs: 5000, beatEveryMs: 4000, beatCountdown: true, events: [] });
    ended(r);
    const beats = r.course.calls.filter((c) => c.path === '/board/heartbeats').map((c) => c.at);
    const gaps = beats.slice(1).map((t, i) => t - beats[i]);
    assert.ok(beats.length >= 3, `${beats.length} beats`);
    assert.ok(Math.min(...gaps) >= 900, `smallest gap ${Math.min(...gaps)} ms`);
    assert.ok(Math.max(...gaps) < 4000, `largest gap ${Math.max(...gaps)} ms`);
  });
});
