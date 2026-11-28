// A fake course for the night, built from the API index (contract.md). Loopback only. Event data shapes and bookings
// are invented: the index does not give them. Used by the tests and by the rehearsal.
//
//   const course = await startFakeCourse({ events: [...], nightMs: 4000 }); course.base; course.calls; await course.close();
//   node /harness/fake-course.mjs <scenario.json> <port> <log.jsonl>
//
// scenario: { nightMs, beatEveryMs, ackWithinMs, redeliver (resend unacked events after ackWithinMs), roles, jobs,
//   closesAt (override, may be bad), events: [{ afterMs, id, seq, type, data, delivery }],
//   faults: [{ path, method, nth, times, kind: 'status'|'badjson'|'redirect'|'drop'|'lostreply', status, to }] }
import { createServer } from 'node:http';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PREFIX = '/challenge';

export async function startFakeCourse(scenario = {}, { port = 0, attempt = 'att-fake-0123456789', logFile } = {}) {
  const s = { nightMs: 4000, beatEveryMs: 2000, ackWithinMs: 60_000, redeliver: false, roles: [], jobs: [], events: [], faults: [], ...scenario };
  const calls = [];
  const stored = new Map(); // "<id> <delivery>" -> { status, at }
  const results = [];
  const acked = new Set();
  const jobs = [...s.jobs];
  const queue = []; // what has been published: { index, event, deliveredAt }
  let window = null;
  const counts = {};
  const timers = [];

  const publish = (e) => {
    const event = { id: e.id, seq: e.seq, type: e.type, at: new Date().toISOString(), delivery: e.delivery ?? 1, data: e.data };
    queue.push({ event, publishedAt: Date.now() });
  };
  const openNight = () => {
    if (window) return window;
    const opens = Date.now();
    window = { opensAt: new Date(opens).toISOString(), closesAt: s.closesAt !== undefined ? s.closesAt : new Date(opens + s.nightMs).toISOString() };
    for (const e of s.events) timers.push(setTimeout(() => publish(e), e.afterMs ?? 0));
    return window;
  };

  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const path = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : url.pathname;
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch {}
      const call = { at: Date.now(), method: req.method, path, query: url.search, body, auth: req.headers.authorization === `Bearer ${attempt}` };
      calls.push(call);
      if (logFile) appendFileSync(logFile, JSON.stringify(call) + '\n');

      const key = `${req.method} ${path}`;
      counts[key] = (counts[key] ?? 0) + 1;
      const fault = s.faults.find((f) => f.path === path && (f.method ?? req.method) === req.method && counts[key] >= (f.nth ?? 1) && counts[key] < (f.nth ?? 1) + (f.times ?? 1));
      if (fault) {
        call.fault = fault.kind;
        if (fault.kind === 'drop') return req.socket.destroy();
        if (fault.kind === 'hang') return undefined; // never answered: the client's own timeout has to end it
        if (fault.kind === 'badjson') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('<html>not json'); }
        if (fault.kind === 'redirect') { res.writeHead(fault.status ?? 307, { location: fault.to }); return res.end(); }
        if (fault.kind === 'status') { res.writeHead(fault.status ?? 500, { 'content-type': 'application/json' }); return res.end('{"message":"fake failure"}'); }
      }

      const send = (status, obj) => {
        if (fault?.kind === 'lostreply') return req.socket.destroy(); // the course acted, the reply is lost
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (!call.auth) return send(401, { message: 'wrong attempt' });

      if (key === 'GET /board') return send(200, { jobs: jobs.map((j) => ({ ...j, state: j.beatAt && Date.now() - Date.parse(j.beatAt) < s.beatEveryMs * 1.5 ? 'running' : 'stale' })), roles: s.roles, beatEveryMs: s.beatEveryMs });
      if (key === 'POST /board/claims') {
        if (jobs.some((j) => j.id === body?.job)) return send(409, { message: 'job taken' });
        const job = { id: body?.job, owner: body?.role, state: 'running', beatAt: new Date().toISOString() };
        jobs.push(job);
        return send(200, job);
      }
      if (key === 'POST /board/heartbeats') {
        const job = jobs.find((j) => j.id === body?.job);
        if (!job) return send(404, { message: 'no job' });
        // countdown (as the live course on 2026-11-27): a beat before the next one is due leaves beatAt as it is,
        // and nextBeatInMs counts down to that beat. Without it: every beat moves beatAt.
        const due = job.beatAt ? Date.parse(job.beatAt) + s.beatEveryMs : 0;
        if (!s.beatCountdown || Date.now() >= due - 1000) job.beatAt = new Date().toISOString();
        const next = s.beatCountdown ? Math.max(Date.parse(job.beatAt) + s.beatEveryMs - Date.now(), 0) : s.beatEveryMs;
        return send(200, { beatAt: job.beatAt, nextBeatInMs: next });
      }
      if (key === 'POST /events/window') return send(200, openNight());
      if (key === 'GET /events') {
        const after = Number(url.searchParams.get('after') ?? 0);
        const fresh = queue.slice(after).map((q) => q.event);
        queue.slice(after).forEach((q) => (q.sentAt ??= Date.now()));
        if (s.redeliver) {
          for (const q of queue.slice(0, after)) {
            if (!acked.has(q.event.id) && q.sentAt && Date.now() - q.sentAt > s.ackWithinMs) {
              q.sentAt = Date.now();
              fresh.push({ ...q.event, delivery: q.event.delivery + 1 });
              q.event = { ...q.event, delivery: q.event.delivery + 1 };
            }
          }
        }
        return send(200, { events: fresh, cursor: String(queue.length), ackWithinMs: s.ackWithinMs, ...(window ?? {}) });
      }
      if (key === 'POST /events/ack') {
        for (const id of body?.ids ?? []) acked.add(id);
        return send(200, { acked: body?.ids ?? [] });
      }
      if (key === 'POST /events/results') {
        const q = queue.findLast((x) => x.event.id === body?.id); // the latest delivery of that id
        if (!q) return send(404, { message: 'no such event' });
        const k = `${body.id} ${q.event.delivery}`;
        if (!stored.has(k)) stored.set(k, { status: s.keeps?.[body.id] ?? body.result?.status, at: Date.now() }); // keeps: another result than sent
        results.push({ id: body.id, status: body.result?.status, at: Date.now(), msAfterEvent: Date.now() - Date.parse(q.event.at) });
        return send(200, { status: 'recorded', stored: stored.get(k).status });
      }
      return send(404, { message: 'no such call' });
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const host = `127.0.0.1:${server.address().port}`;
  return {
    base: `http://${host}${PREFIX}`,
    host,
    attempt,
    calls,
    results,
    stored,
    acked,
    jobs,
    get window() { return window; },
    count: (method, path) => calls.filter((c) => c.method === method && c.path === path).length,
    async close() {
      timers.forEach(clearTimeout);
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, port, log] = process.argv.slice(2);
  if (!log) { console.error('usage: fake-course.mjs <scenario.json> <port> <log.jsonl>'); process.exit(1); }
  const course = await startFakeCourse(JSON.parse(readFileSync(file, 'utf8')), { port: Number(port), logFile: log });
  console.log(`fake course at ${course.base}`);
}
