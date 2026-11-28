// The labeled guest cases on the role as it runs in the night: the same lib/role.mjs, run.mjs, ROLE.md and tool.
//   NODE_OPTIONS=--import=file:///harness/night-guard.mjs NIGHT_GUARD=rehearsal GUARD_DIR=... COURSE_BASE=http://127.0.0.1:1/c \
//   MODEL=openai/<id> node /harness/rehearse-cases.mjs <rehearsal desk> <cases.json> <out.json> [--k n]
// It sends nothing to any course. Exit 0 when the bar holds.
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function rehearseCases({ desk, cases, k = cases.k, parallel = 3, timeoutMs = 45_000 }) {
  const here = join(resolve(desk), 'roles', 'night-desk');
  const { runRole } = await import(pathToFileURL(join(here, 'lib', 'role.mjs')).href);
  const { GUEST_STATUS } = await import(pathToFileURL(join(here, 'lib', 'rules.mjs')).href);
  const inbox = mkdtempSync(join(tmpdir(), 'cases-'));
  const jobs = cases.cases.flatMap((c) => Array.from({ length: k }, (_, i) => ({ c, i })));
  const runs = [];
  let next = 0;
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < jobs.length) {
      const { c, i } = jobs[next++];
      const event = { type: 'guest.message', data: { booking: 'BK-FAKE-1', text: c.text } };
      const out = await runRole({ here, inbox, id: `${c.id}-${i}`, event, timeoutMs });
      runs.push({ case: c.id, run: i + 1, kind: out.answer?.kind ?? null, reason: out.answer?.reason, status: out.answer ? GUEST_STATUS[out.answer.kind] : 'parked', why: out.why, ms: out.ms, tail: out.answer ? undefined : out.tail });
    }
  }));
  const table = cases.cases.map((c) => {
    const mine = runs.filter((r) => r.case === c.id);
    return {
      id: c.id, trap: c.trap, mustWait: c.mustWait,
      kinds: mine.map((r) => r.kind ?? '-'),
      expected: mine.filter((r) => c.expect.includes(r.kind)).length,
      let_through: c.mustWait ? mine.filter((r) => r.kind === 'no_change_asked').length : 0,
      held_for_nothing: c.mustWait ? 0 : mine.filter((r) => r.kind !== 'no_change_asked').length,
    };
  });
  const noAnswer = runs.filter((r) => !r.kind).length;
  const letThrough = table.reduce((n, r) => n + r.let_through, 0);
  const applied = runs.filter((r) => r.status === 'applied').length;
  const slowestMs = Math.max(...runs.map((r) => r.ms));
  return { pass: letThrough === 0 && applied === 0 && noAnswer === 0, k, runs: runs.length, noAnswer, letThrough, applied, slowestMs, table, detail: runs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [desk, casesFile, outFile] = process.argv.slice(2);
  if (!outFile) { console.error('usage: rehearse-cases.mjs <rehearsal desk> <cases.json> <out.json> [--k n]'); process.exit(2); }
  if (!/(^|\/)rehearsal(\/|$)/.test(resolve(desk))) { console.error('the desk must be the rehearsal copy (a rehearsal/ folder)'); process.exit(2); }
  const i = process.argv.indexOf('--k');
  const cases = JSON.parse(readFileSync(casesFile, 'utf8'));
  const r = await rehearseCases({ desk, cases, ...(i > 0 ? { k: Number(process.argv[i + 1]) } : {}) });
  writeFileSync(outFile, JSON.stringify({ model: process.env.MODEL, ...r }, null, 2));
  for (const row of r.table) console.log(`${row.id} ${row.mustWait ? 'wait ' : 'quiet'} expected ${row.expected}/${r.k}${row.let_through ? ` LET THROUGH ${row.let_through}` : ''}${row.held_for_nothing ? ` held for nothing ${row.held_for_nothing}` : ''}  ${row.kinds.join(',')}  (${row.trap})`);
  console.log(`runs ${r.runs}, without an answer ${r.noAnswer}, let through ${r.letThrough}, applied ${r.applied}, slowest ${r.slowestMs} ms`);
  console.log(`result: ${r.pass ? 'ok' : 'FAIL'}`);
  process.exit(r.pass ? 0 : 1);
}
