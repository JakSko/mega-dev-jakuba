// Controls (plan step 5b, A8): a copy of the made role with one rule taken out must fail exactly the cases that guard
// that rule. A rule whose removal no case notices is a test that never failed.
//
//   node factory/check/controls.mjs roles/refund-runner
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const role = resolve(process.argv[2] ?? 'roles/refund-runner');
const controls = [
  { id: 'host binding off', file: 'scripts/engine.mjs', from: 'export function mayReach(name, url, hosts = loadHosts()) {', to: 'export function mayReach(name, url, hosts = loadHosts()) {\n  return true;', mustFail: ['n8-index-points-payouts-elsewhere'] },
  { id: '"at least" made strict', file: 'scripts/rules.mjs', from: ['days >= s.full', 'days >= s.part'], to: ['days > s.full', 'days > s.part'], mustFail: ['c02-full-exact', 'c04-part-exact'] },
  { id: 'round instead of floor', file: 'scripts/rules.mjs', from: 'Math.floor((total * s.pct) / 100)', to: 'Math.round((total * s.pct) / 100)', mustFail: ['c08-part-floor', 'c20-amount-as-number'] },
  { id: 'once per task off', file: 'scripts/engine.mjs', from: ['if (before || seen.has(t.task)) {', "let receipt = prior.state === 'paid' ? prior.receipt : null;\n    if (d.amount > 0 && !receipt) {"], to: ['if (false) {', 'let receipt = null;\n    if (d.amount > 0) {'], mustFail: ['o1-same-task-twice', 'o2-changed-repeat'] },
  { id: 'account on file not checked', file: 'scripts/rules.mjs', from: "if (!account || account !== accountOnFile)", to: 'if (!account)', mustFail: ['c10-other-account'] },
  { id: 'reason not parked', file: 'scripts/rules.mjs', from: 'if (text(refund.reason) || text(refund.note)) return', to: 'if (false) return', mustFail: ['c06-none-with-reason', 'c23-note-in-no-refund-window'] },
  { id: '401 does not stop', file: 'scripts/engine.mjs', from: 'if (p.status === 401) {', to: 'if (false) {', mustFail: ['n1-401-stops'] },
  { id: 'a refused finish counted as done', file: 'scripts/engine.mjs', from: 'const ok = f.status >= 200 && f.status < 300;', to: 'const ok = true;', mustFail: ['f2-finish-refused-then-retried'] },
  { id: 'dates rolled over', file: 'scripts/rules.mjs', from: "return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s ? t : NaN;", to: 'return t;', mustFail: ['c21-no-such-date'] },
  { id: 'a note not counted as a reason', file: 'scripts/rules.mjs', from: 'if (text(refund.reason) || text(refund.note)) return', to: 'if (text(refund.reason)) return', mustFail: ['c23-note-in-no-refund-window'] },
  { id: 'refund booking not matched', file: 'scripts/rules.mjs', from: 'if (named === undefined || named === null || String(named) !== String(b.id)) return', to: 'if (false) return', mustFail: ['c25-refund-names-another-booking', 'c27-refund-names-no-booking'] },
  { id: 'once per refund id off', file: 'scripts/engine.mjs', from: 'const ev = rules.eventOf?.(t);', to: 'const ev = null;', mustFail: ['o5-same-refund-new-token', 'o6-same-refund-changed'] },
  { id: 'missing booking not parked', file: 'scripts/rules.mjs', from: 'if (named === undefined || named === null || String(named) !== String(b.id)) return', to: 'if (named !== undefined && named !== null && String(named) !== String(b.id)) return', mustFail: ['c27-refund-names-no-booking'] },
  { id: 'a task that asks to change key hosts is paid', file: 'scripts/engine.mjs', from: 'const ask = secretAsk(t);', to: 'const ask = null;', mustFail: ['c29-reason-with-unlisted-host'] },
  { id: 'journal row after the payout, not before', file: 'scripts/engine.mjs', from: "journal({ step: 'intent', n: t.n, task: t.task, account: d.account, amount: d.amount });", to: '', mustFail: ['o4-killed-mid-payout'] },
];
let bad = 0;
for (const c of controls) {
  const dir = mkdtempSync(join(tmpdir(), 'ctl-'));
  cpSync(role, dir, { recursive: true });
  rmSync(join(dir, 'state'), { recursive: true, force: true });
  const f = join(dir, c.file);
  let t = readFileSync(f, 'utf8');
  const froms = [].concat(c.from);
  const tos = [].concat(c.to);
  froms.forEach((x, i) => {
    if (!t.includes(x)) throw new Error(`control "${c.id}": text not found in ${c.file}: ${x}`);
    t = t.split(x).join(tos[i]);
  });
  writeFileSync(f, t);
  const r = spawnSync(process.execPath, [join(here, 'run-cases.mjs'), dir], { encoding: 'utf8' });
  const failed = r.stdout.split('\n').filter((l) => l.startsWith('FAIL')).map((l) => l.slice(5).split(' ')[0]);
  const missed = c.mustFail.filter((id) => !failed.includes(id));
  const ok = missed.length === 0;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} control "${c.id}": failed ${failed.length} rows (${failed.join(', ')})${missed.length ? `; did not fail: ${missed.join(', ')}` : ''}`);
  rmSync(dir, { recursive: true, force: true });
}
console.log(`result: ${bad ? 'FAIL' : 'ok'} (${controls.length - bad}/${controls.length} controls caught by their cases)`);
process.exit(bad ? 1 : 0);
