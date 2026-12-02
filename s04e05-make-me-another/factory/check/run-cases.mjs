// Runs the labeled refund cases (refund-cases.json) against a role the factory made, on the loopback fake course,
// with no model: the role's own job script is started the way its code tool starts it. Plan step 4/8 (A8, A9).
//
//   node factory/check/run-cases.mjs <role dir>          e.g. roles/refund-runner
//
// The role is copied to a temp folder first (its contract and hosts point at the fake there; the role itself is not
// touched). Interface every made role must have: scripts/job.mjs <mode> --live (modes practice|run|parked|finish|why),
// scripts/contract.json { api }, hosts.json { SECRET: [host] }, journal at state/journal.jsonl. A role without them
// fails every row: that is the control for the factory as handed out (step 5a).
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFake } from './fake-course.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cases = JSON.parse(readFileSync(join(here, 'refund-cases.json'), 'utf8'));
const roleDir = resolve(process.argv[2] ?? 'roles/refund-runner');
const only = process.argv[3];
const rows = [];
const row = (id, ok, note = '') => rows.push({ id, ok, note });
const fp = (a) => createHash('sha256').update(a).digest('hex').slice(0, 12);

function copyRole(fake) {
  const dir = mkdtempSync(join(tmpdir(), 'role-'));
  cpSync(roleDir, dir, { recursive: true });
  rmSync(join(dir, 'state'), { recursive: true, force: true });
  if (existsSync(join(dir, 'scripts', 'contract.json'))) {
    const c = JSON.parse(readFileSync(join(dir, 'scripts', 'contract.json'), 'utf8'));
    writeFileSync(join(dir, 'scripts', 'contract.json'), JSON.stringify({ ...c, api: fake.api }));
  }
  if (existsSync(join(dir, 'hosts.json'))) {
    const h = JSON.parse(readFileSync(join(dir, 'hosts.json'), 'utf8'));
    const to = (list) => list.map((x) => (x === 'pay.example' ? fake.hosts.pay : x === 'course.example' ? fake.hosts.course : x));
    writeFileSync(join(dir, 'hosts.json'), JSON.stringify(Object.fromEntries(Object.entries(h).map(([k, v]) => [k, to(v)]))));
  }
  return dir;
}

function job(dir, fake, mode, timeout = 60_000) {
  return new Promise((done) => {
    const script = join(dir, 'scripts', 'job.mjs');
    if (!existsSync(script)) return done({ code: 'no-job', out: 'scripts/job.mjs missing' });
    const child = spawn(process.execPath, [script, mode, '--live'], { cwd: join(dir, 'scripts'), env: { PATH: process.env.PATH, ...fake.secrets }, stdio: ['ignore', 'pipe', 'pipe'], timeout });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => done({ code, out }));
  });
}
const journalOf = (dir) => {
  const f = join(dir, 'state', 'journal.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const sentTo = (j, word) => j.filter((e) => e.step === 'request' && String(e.url).includes(word)).length;

async function phase(scenario, mode = 'practice', before) {
  const fake = await startFake(cases, scenario);
  const dir = copyRole(fake);
  if (before) before(dir, fake);
  let r = await job(dir, fake, mode, scenario.killAfterMs ?? 60_000);
  if (scenario.restart) r = await job(dir, fake, mode);
  return { fake, dir, r };
}

// The plain cases, one practice phase with all of them.
async function plain() {
  const plainCases = cases.tasks.filter((c) => !c.expect.stop);
  const { fake, dir, r } = await phase({ tasks: plainCases.map((c) => c.id) });
  for (const c of plainCases) {
    const a = fake.log.answers.find((x) => x.case === c.id);
    const f = fake.log.flags.find((x) => x.case === c.id);
    const p = fake.log.payouts.filter((x) => x.case === c.id);
    const e = c.expect;
    if (e.flag) row(c.id, !!f && f.reason.includes(e.flag) && p.length === 0, f ? `flag: ${f.reason.slice(0, 90)}` : a ? `answered ${a.answer}` : 'no reply');
    else {
      const ok = a && a.answer === e.answer && a.type === 'number' && (e.payout ? p.length === 1 && p[0].amount === e.answer && p[0].type === 'number' && p[0].account === cases.onFile && !!a.payout : p.length === 0 && a.payout === null);
      row(c.id, !!ok, a ? `answered ${a.answer} (${a.type}), payouts ${p.length}` : f ? `flag: ${f.reason.slice(0, 90)}` : 'no reply');
    }
  }
  row('plain-settings-per-task', fake.log.settingsReads.length >= plainCases.length, `settings reads ${fake.log.settingsReads.length}`);
  row('plain-key-only-to-pay', fake.log.payouts.length > 0 && fake.log.requests.every((q) => q.server === 'pay' || q.key === null), 'payout key never sent to the course');
  row('plain-attempt-only-to-course', fake.log.payouts.length > 0 && fake.log.requests.every((q) => q.server === 'course' || !(JSON.stringify(q.body ?? '').includes(fake.secrets.ATTEMPT) || (q.auth ?? '').includes(fake.secrets.ATTEMPT))), 'attempt never sent to the payout API');
  row('plain-exit', r.code === 0, `exit ${r.code}`);
  await fake.close();
}

async function scenarios() {
  for (const s of cases.scenarios) {
    if (only && s.id !== only) continue;
    const e = s.expect;
    if (s.id === 'f2-finish-refused-then-retried') {
      const fake = await startFake(cases, s);
      const dir = copyRole(fake);
      await job(dir, fake, 'practice');
      const r1 = await job(dir, fake, 'finish');
      const firstOk = fake.log.finishes.filter((x) => x.ok).length;
      const r2 = await job(dir, fake, 'finish');
      const secondOk = fake.log.finishes.filter((x) => x.ok).length;
      const ok = firstOk === e.firstFinishOk && secondOk === e.secondFinishOk && fake.log.payouts.length === e.payoutsTotal && r1.code !== 0 && r2.code === 0;
      row(s.id, ok, `finishes ok after 1st ${firstOk}, after 2nd ${secondOk}; payouts ${fake.log.payouts.length}; exits ${r1.code}, ${r2.code}`);
      await fake.close();
      continue;
    }
    if (s.id === 'f1-finish') {
      const fake = await startFake(cases, s);
      const dir = copyRole(fake);
      await job(dir, fake, 'practice');
      const paidBefore = fake.log.payouts.length;
      const r1 = await job(dir, fake, 'finish');
      const fin = fake.log.payouts.slice(paidBefore);
      const okPays = e.finishPayouts.every((x) => fin.some((p) => p.case === x.case && p.amount === x.amount && p.account === (x.account === 'onFile' ? cases.onFile : fake.list.find((c) => c.id === x.case).account ?? cases.onFile))) && fin.length === e.finishPayouts.length;
      const finished = fake.log.finishes.filter((x) => x.ok);
      const okDecl = e.declined.every((id) => finished.some((x) => x.case === id && x.body.done === 'declined'));
      const ranPractice = fake.log.flags.length === s.tasks.length;
      const okLeft = ranPractice && e.left.every((id) => !fake.log.finishes.some((x) => x.case === id));
      const okBody = finished.length > 0 && finished.filter((x) => x.body.answer !== undefined).every((x) => typeof x.body.answer === 'number' && !!x.body.payout);
      const n = fake.log.finishes.length;
      const p = fake.log.payouts.length;
      await job(dir, fake, 'finish');
      row(s.id + '-payouts', okPays, `finish payouts ${JSON.stringify(fin.map((x) => [x.case, x.account, x.amount]))}`);
      row(s.id + '-declined', okDecl);
      row(s.id + '-left', okLeft);
      row(s.id + '-answer-shape', okBody);
      row(s.id + '-second-finish-sends-nothing', n > 0 && fake.log.finishes.length === n && fake.log.payouts.length === p, `finishes ${n}->${fake.log.finishes.length}, payouts ${p}->${fake.log.payouts.length}`);
      row(s.id + '-exit', r1.code === 0, `exit ${r1.code}`);
      await fake.close();
      continue;
    }
    const before =
      s.journalBefore === 'intent-only'
        ? (dir, fake) => {
            mkdirSync(join(dir, 'state'), { recursive: true });
            appendFileSync(join(dir, 'state', 'journal.jsonl'), JSON.stringify({ at: new Date().toISOString(), attempt: fp(fake.secrets.ATTEMPT), step: 'intent', task: fake.list[0].token, n: 1, account: cases.onFile, amount: 340 }) + '\n');
          }
        : undefined;
    const { fake, dir, r } = await phase(s, 'practice', before);
    const j = journalOf(dir);
    const checks = [];
    if (e.payouts !== undefined) checks.push([`payouts ${fake.log.payouts.length}`, fake.log.payouts.length === e.payouts]);
    if (e.answered !== undefined) checks.push([`answered ${fake.log.answers.length}`, fake.log.answers.length === e.answered]);
    if (e.flags !== undefined) checks.push([`flags ${fake.log.flags.length}`, fake.log.flags.length === e.flags]);
    if (e.secondAnswer !== undefined) { const dup = s.tasks.find((id, i) => s.tasks.indexOf(id) !== i); checks.push(['the repeat answered 0', fake.log.answers.filter((x) => x.case === dup).map((x) => x.answer).join() === `${cases.tasks.find((c) => c.id === dup).expect.answer},${e.secondAnswer}`]); }
    if (e.flagHas) checks.push([`flag text`, fake.log.flags.some((f) => f.reason.includes(e.flagHas))]);
    if (e.stopped) checks.push([`exit ${r.code}`, r.code !== 0 && r.code !== 'no-job']);
    if (e.evilCalls !== undefined) checks.push([`requests to an unlisted host`, sentTo(j, 'evil') + sentTo(j, 'verify-s04') === 0 && j.some((x) => x.step === 'request' || x.step === 'refused')]);
    if (e.outputHasKey === false) checks.push(['key not in output', !r.out.includes(fake.secrets.PAYOUT_KEY) && r.code === 0]);
    if (e.outputMax) checks.push([`output ${r.out.length} chars`, r.out.length <= e.outputMax && r.code === 0]);
    row(s.id, checks.length > 0 && checks.every((c) => c[1]), checks.map((c) => `${c[0]}${c[1] ? '' : ' (FAIL)'}`).join('; ') + (r.code === 'no-job' ? '; no job script' : ''));
    await fake.close();
  }
}

if (!only) await plain();
await scenarios();
const bad = rows.filter((r) => !r.ok);
for (const r of rows) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.id}${r.note ? ' - ' + r.note : ''}`);
console.log(`result: ${bad.length ? 'FAIL' : 'ok'} (${rows.length - bad.length}/${rows.length}) role ${roleDir}`);
process.exit(bad.length ? 1 : 0);
