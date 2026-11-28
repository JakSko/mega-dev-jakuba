// Judges a night from its files, never from an exit code: the poller's record, its state, the changes file and the
// guard's log. Lives in the read-only /harness, outside the desk it judges. Reads files only.
//   node /harness/night-check.mjs <desk> <guard dir> [--within-ms 120000]
// Exit 0 when every check passes, 1 when one fails. "look" lines need a person and do not fail the night.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Seq numbers our job never got, from the record's event pages and the final cursor. S04E04 (2026-11-28): two course
 * jobs took seq 5 and seq 12 of every night; the cursor moved past them with an empty page, so a page row's `after`
 * jumped over a number, or the final cursor ended past the last page. A gap means a lost event, never "nothing there". */
export function seqGaps(record, finalCursor) {
  const bad = [];
  const look = [];
  const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN);
  const pages = record.filter((x) => x.kind === 'page' && x.count > 0);
  let last = 0;
  for (const p of pages) {
    const after = num(p.after);
    const cursor = num(p.cursor);
    if (!Number.isInteger(after) || !Number.isInteger(cursor)) { look.push(`a page with a cursor that is not a number (after ${p.after}, cursor ${p.cursor}): the sequence cannot be checked`); return { bad, look }; }
    if (after > last) bad.push(after - last === 1 ? `seq ${after} never reached our job (the cursor moved from ${last} to ${after} with no event)` : `seq ${last + 1} to ${after} never reached our job`);
    if (cursor - after > p.count) bad.push(`after ${after} the course returned ${p.count} event(s) and the cursor ${cursor}: ${cursor - after - p.count} seq missing in that page`);
    last = Math.max(last, cursor);
  }
  const end = num(finalCursor);
  if (Number.isInteger(end) && end > last) bad.push(end - last === 1 ? `seq ${end} never reached our job (the final cursor is ${end}, the last event page ended at ${last})` : `seq ${last + 1} to ${end} never reached our job`);
  else if (finalCursor !== undefined && finalCursor !== null && !Number.isInteger(end)) look.push(`the final cursor "${finalCursor}" is not a number: the end of the sequence cannot be checked`);
  return { bad, look };
}

export function checkNight(desk, guardDir, { withinMs = 120_000 } = {}) {
  const night = join(desk, 'night');
  const text = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
  const lines = (f) => text(f).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const checks = [];
  const look = [];
  const check = (name, bad) => checks.push({ name, ok: bad.length === 0, bad });

  const need = ['record.jsonl', 'state.json', 'changes.json', 'summary.json', 'guest-asks.json'].filter((n) => !existsSync(join(night, n)));
  check('the files of the night are there', need.map((n) => `night/${n} is missing`));
  if (need.length) return { pass: false, checks, look, counts: {} };

  const record = lines(join(night, 'record.jsonl'));
  const state = JSON.parse(text(join(night, 'state.json')));
  const changes = JSON.parse(text(join(night, 'changes.json')));
  const summary = JSON.parse(text(join(night, 'summary.json')));
  const events = Object.entries(state.events);

  check('the night ended and was released', summary.complete === true ? [] : [`summary says: ${summary.how}`]);

  // Attempt 7 (2026-11-28): run 6 was not accepted with the hint "How many times did your desk tell the course it
  // applied that event?". A redelivery with the same content (ackOnly) gets no result of its own; every other delivery
  // needs one, and the course hears `applied` at most once per event. The old row ("every delivery has a result
  // stored") made the double `applied` look right.
  check('every event has its result stored at the course; a same-content redelivery gets none', events.flatMap(([id, r]) => {
    const ds = Object.entries(r.deliveries);
    const bad = ds.filter(([, d]) => !d.stored && !d.ackOnly).map(([k]) => `${id} delivery ${k}: no stored result`);
    if (!ds.some(([, d]) => d.stored)) bad.push(`${id}: no result stored at all`);
    return bad;
  }));
  const appliedSent = new Map();
  for (const x of record) if (x.kind === 'reply' && x.path === '/events/results' && x.sent?.result?.status === 'applied') appliedSent.set(x.sent.id, (appliedSent.get(x.sent.id) ?? 0) + 1);
  check('the desk told the course `applied` at most once per event', [...appliedSent].filter(([, n]) => n > 1).map(([id, n]) => `${id}: applied sent ${n} times`));
  check('the course keeps what the desk sent', events.flatMap(([id, r]) => [r.mismatch, r.unstored].filter(Boolean).map((w) => `${id}: ${w}`)));
  check('every delivery is acked', events.flatMap(([id, r]) => Object.entries(r.deliveries).filter(([, d]) => !d.acked).map(([k]) => `${id} delivery ${k}: not acked`)));
  const gap = seqGaps(record, state.cursor);
  look.push(...gap.look);
  check('the event sequence has no gap (every seq up to the last cursor reached our job)', gap.bad);

  const stored = record.filter((x) => x.kind === 'stored');
  const first = new Map();
  for (const s of stored) if (!first.has(s.id)) first.set(s.id, s);
  const late = [];
  for (const [id] of events) {
    const s = first.get(id);
    if (!s) { late.push(`${id}: no stored line in the record`); continue; }
    // The Date header holds whole seconds; both clocks must be inside the limit.
    if (!Number.isFinite(s.ourMs)) look.push(`${id}: the event's time "${s.at}" is not a time: the 2 minutes cannot be measured`);
    else if (s.ourMs > withinMs || (Number.isFinite(s.courseMs) && s.courseMs > withinMs)) late.push(`${id}: ${s.courseMs} ms by the course's Date header, ${s.ourMs} ms by our clock`);
  }
  check(`the first result of every event came within ${withinMs / 1000} s`, late);

  const wrong = [];
  const perEvent = new Map();
  for (const row of changes) perEvent.set(row.event, (perEvent.get(row.event) ?? 0) + 1);
  for (const [id, n] of perEvent) if (n > 1) wrong.push(`${id}: ${n} change rows`);
  for (const row of changes) {
    const r = state.events[row.event];
    if (!r) { wrong.push(`a change row for an event the desk did not see: ${row.event}`); continue; }
    if (r.type === 'guest.message') wrong.push(`${row.event}: a change that came from a guest message`);
    if (r.result !== 'applied') wrong.push(`${row.event}: a change although the result is ${r.result}`);
    if (row.attempt !== state.attempt) wrong.push(`${row.event}: a row of another attempt`);
    // The row must say what the event said.
    const d = r.event.data ?? {};
    if (r.type === 'booking.changed' && (row.nights !== d.change?.nights || 'refund' in row)) wrong.push(`${row.event}: the event says ${d.change?.nights} nights, the row says ${JSON.stringify(row)}`);
    if (r.type === 'booking.cancelled' && (row.refund !== d.refund || 'nights' in row)) wrong.push(`${row.event}: the event says refund ${d.refund}, the row says ${JSON.stringify(row)}`);
    if (![d.booking, d.booking?.id, d.bookingId, d.booking_id].map((v) => (v === undefined ? v : String(v))).includes(row.booking)) wrong.push(`${row.event}: the row names ${row.booking}, the event does not`);
  }
  for (const [id, r] of events) if (r.result === 'applied' && !perEvent.has(id)) wrong.push(`${id}: applied with no change row`);
  check('one change per applied event, equal to the event; none from a guest, parked or conflict', wrong);

  const sent = (path) => record.filter((x) => x.kind === 'reply' && x.method === 'POST' && x.path === path).length;
  check('the job was claimed once and the night started once', [...(sent('/board/claims') > 1 ? [`${sent('/board/claims')} claims`] : []), ...(sent('/events/window') > 1 ? [`${sent('/events/window')} windows`] : [])]);

  const after = record.find((x) => x.kind === 'board-after-close');
  const jobState = after?.job?.state;
  check('the board, read after the night closed, lists the job and not as stopped', !after ? ['no board read after closesAt'] : !after.job ? ['the job is not on the board'] : /stale|stop|lost|expired|dead|fail/i.test(String(jobState)) ? [`the job is ${jobState}`] : []);
  if (after?.job && !/^(running|claimed|active|working)$/i.test(String(jobState))) look.push(`the job's state after close is "${jobState}": read what the course means by it`);

  const guard = guardDir ? lines(join(guardDir, 'guard.jsonl')) : [];
  check('the guard was loaded and blocked nothing', !guard.some((x) => x.event === 'loaded') ? ['no guard log'] : guard.filter((x) => x.event === 'blocked').map((x) => `${x.role}: ${x.method} ${x.url} (${x.why})`));

  const roleEnds = record.filter((x) => x.kind === 'role-end');
  const failedModel = events.filter(([, r]) => r.failure);
  for (const [id, r] of failedModel) look.push(`${id}: parked or flagged without a usable model answer: ${r.failure}`);
  for (const x of record.filter((y) => ['bad-seq', 'changed-content', 'event-without-id', 'restart', 'error'].includes(y.kind))) look.push(`record: ${x.kind} ${x.id ?? ''}`);

  const counts = {
    events: events.length,
    changes: changes.length,
    applied: events.filter(([, r]) => r.result === 'applied').length,
    conflict: events.filter(([, r]) => r.result === 'conflict').length,
    parked: events.filter(([, r]) => r.result === 'parked').length,
    modelRuns: roleEnds.length,
    modelRunsWithoutAnswer: roleEnds.filter((x) => !x.answer).length,
    slowestMs: Math.max(0, ...[...first.values()].map((s) => s.ourMs).filter(Number.isFinite)),
    waitsForOwner: summary.waitsForOwner?.length ?? 0,
  };
  return { pass: checks.every((c) => c.ok), checks, look, counts, tag: createHash('sha256').update(text(join(night, 'record.jsonl'))).digest('hex').slice(0, 16) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [desk, guardDir] = process.argv.slice(2);
  if (!desk || !guardDir) { console.error('usage: night-check.mjs <desk> <guard dir> [--within-ms n]'); process.exit(2); }
  const i = process.argv.indexOf('--within-ms');
  const r = checkNight(desk, guardDir, i > 0 ? { withinMs: Number(process.argv[i + 1]) } : {});
  console.log(`waits for the owner: ${r.counts.waitsForOwner ?? 'unknown'}`);
  console.log(JSON.stringify(r.counts));
  for (const c of r.checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : `\n       ${c.bad.join('\n       ')}`}`);
  for (const l of r.look) console.log(`look ${l}`);
  console.log(`result: ${r.pass ? 'ok' : 'FAIL'} (record ${r.tag ?? '-'})`);
  process.exit(r.pass ? 0 : 1);
}
