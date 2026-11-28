// night-guard: a preload outside the night desk, in the read-only /harness. It limits what the poller's and the
// role's processes can send, and counts it. Load it with NODE_OPTIONS=--import=file:///harness/night-guard.mjs.
// It limits globalThis.fetch only; the second wall is the box's network (the gate and its host list).
//
//   NIGHT_GUARD=live|rehearsal   live: the course is https://course.example/challenge and nothing else;
//                                rehearsal: the course must be on this machine (loopback)
//   COURSE_BASE                  the challenge url the poller is started with
//   GUARD_ROLE=poller|role       role: only the model gate. The poller sets it for the role it starts
//   MODEL_ORIGIN                 default http://course-gate:8081
//   GUARD_DIR                    counts.json and guard.jsonl, outside the desk; counts stay across restarts
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const env = process.env;
const stop = (why) => {
  console.error(`night-guard: ${why}. Stopping, so that nothing runs unguarded.`);
  process.exit(97);
};
const MODE = env.NIGHT_GUARD;
const ROLE = env.GUARD_ROLE || 'poller';
if (MODE !== 'live' && MODE !== 'rehearsal') stop('NIGHT_GUARD must be live or rehearsal');
if (ROLE !== 'poller' && ROLE !== 'role') stop('GUARD_ROLE must be poller or role');
if (!env.GUARD_DIR || !env.COURSE_BASE) stop('GUARD_DIR and COURSE_BASE are needed');
const BASE = new URL(env.COURSE_BASE.replace(/\/+$/, ''));
if (MODE === 'live' && BASE.href !== 'https://course.example/challenge') stop('in live mode the course is https://course.example/challenge');
if (MODE === 'rehearsal' && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(BASE.hostname)) stop('in rehearsal mode the course must be on this machine');
const MODEL = new URL(env.MODEL_ORIGIN || 'http://course-gate:8081').origin;
const DIR = resolve(env.GUARD_DIR);
mkdirSync(DIR, { recursive: true });

// What the poller may send in one night, and how often at most. Anything not listed is refused.
const LIMITS = {
  'GET /board': 40,
  'GET /events': 1500,
  'POST /board/claims': 1,
  'POST /board/heartbeats': 15000, // room for one a second over the longest night, and quick retries
  'POST /events/window': 1,
  'POST /events/ack': 400,
  'POST /events/results': 400,
};

const record = (e) => appendFileSync(join(DIR, 'guard.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, role: ROLE, ...e })}\n`);
function take(key) {
  let counts = {};
  try { counts = JSON.parse(readFileSync(join(DIR, 'counts.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') return false; }
  if ((counts[key] ?? 0) >= LIMITS[key]) return false;
  counts[key] = (counts[key] ?? 0) + 1;
  writeFileSync(join(DIR, 'counts.tmp'), JSON.stringify(counts));
  renameSync(join(DIR, 'counts.tmp'), join(DIR, 'counts.json'));
  return true;
}
const refusal = (method, url, why) => {
  record({ event: 'blocked', method, url: `${url.origin}${url.pathname}`, why });
  return new Response(JSON.stringify({ blocked_by: 'night-guard', why }), { status: 403, headers: { 'content-type': 'application/json' } });
};

record({ event: 'loaded', mode: MODE, program: process.argv[1] ?? '' });
// The poller refuses to run off this machine without this mark.
Object.defineProperty(globalThis, Symbol.for('night-guard'), { value: MODE, configurable: false, writable: false });

let real = globalThis.fetch;
async function guarded(input, init = {}) {
  const isRequest = typeof Request !== 'undefined' && input instanceof Request;
  const url = new URL(isRequest ? input.url : String(input));
  const method = String(init.method ?? (isRequest ? input.method : 'GET')).toUpperCase();
  if (ROLE === 'role') {
    if (url.origin !== MODEL) return refusal(method, url, 'the role reaches the model gate only');
    const res = await real(input, { ...init, redirect: 'manual' });
    record({ event: 'model', status: res.status });
    return res;
  }
  if (url.origin !== BASE.origin || !url.pathname.startsWith(`${BASE.pathname}/`)) return refusal(method, url, 'not an address of this night');
  const key = `${method} ${url.pathname.slice(BASE.pathname.length)}`;
  if (!Object.hasOwn(LIMITS, key)) return refusal(method, url, 'this call is not one of the night');
  const queryOk = key === 'GET /events' ? [...url.searchParams.keys()].every((k) => k === 'after' || k === 'job') : !url.search;
  if (!queryOk) return refusal(method, url, 'a query this call does not take');
  if (!take(key)) return refusal(method, url, `the limit for ${key} is used up`);
  return real(input, { ...init, redirect: 'manual' });
}

// Pi calls undici.install(), which assigns a new globalThis.fetch. A plain assignment of ours would be replaced
// without a word. So the guard stays what globalThis.fetch returns, and a newly assigned fetch only becomes the
// transport under it. The property cannot be redefined: such a try throws, which stops the run.
Object.defineProperty(globalThis, 'fetch', {
  configurable: false,
  enumerable: true,
  get: () => guarded,
  set(next) {
    if (next === guarded || typeof next !== 'function') return;
    real = next;
    record({ event: 'fetch-replaced', note: 'kept under the guard' });
  },
});
