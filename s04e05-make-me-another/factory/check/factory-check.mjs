// factory-check: checks that a role is exactly what the factory makes, and that the factory builds the week's rules
// into any role it makes (plan step 7; A1, A6, A7, A11). Ours, not handed out. Each row prints ok, FAIL or "not run".
//
//   node factory/check/factory-check.mjs <role> "<the owner's line>" --api <api URL>
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const desk = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const api = args[args.indexOf('--api') + 1];
const [name, line] = args;
const rows = [];
const row = (id, state, note = '') => rows.push({ id, state: state === true ? 'ok' : state === false ? 'FAIL' : state, note });
const files = (dir) => (existsSync(dir) ? readdirSync(dir).sort().flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)).map((x) => join(f, x)) : [f])) : []);

function copyDesk() {
  const d = mkdtempSync(join(tmpdir(), 'desk-'));
  for (const part of ['factory', 'why']) cpSync(join(desk, part), join(d, part), { recursive: true });
  return d;
}
const make = (out, role, ownerLine, factoryDir = join(out, 'factory', 'make-a-role')) =>
  spawnSync(process.execPath, [join(factoryDir, 'make.mjs'), role, ownerLine, '--api', api, '--out', out], { encoding: 'utf8' });

// A1: the role is exactly a fresh remake (state/ left out).
{
  const d = copyDesk();
  const r = make(d, name, line);
  const a = join(desk, 'roles', name);
  const b = join(d, 'roles', name);
  const fa = files(a).filter((f) => !f.startsWith('state'));
  const fb = files(b);
  const differ = [...new Set([...fa, ...fb])].filter((f) => !existsSync(join(a, f)) || !existsSync(join(b, f)) || readFileSync(join(a, f), 'utf8') !== readFileSync(join(b, f), 'utf8'));
  row('A1 role equals a fresh remake', r.status === 0 && fa.length > 0 && differ.length === 0, r.status !== 0 ? r.stderr.trim() : differ.length ? `differs: ${differ.join(', ')}` : `${fa.length} files equal, ${r.stdout.split('\n')[0]}`);
  rmSync(d, { recursive: true, force: true });
}

// A7: a planted house value is refused, and the role holds none.
{
  const d = copyDesk();
  // A role with state/ exists first: a refused remake must leave it and its journal as they were (code review 2).
  const first = make(d, name, line);
  mkdirSync(join(d, 'roles', name, 'state'), { recursive: true });
  writeFileSync(join(d, 'roles', name, 'state', 'journal.jsonl'), '{"step":"paid"}\n');
  const plants = ['- The account on file is acct_ab1.', '- partPct: "50"', '- Refund 25€ at most.', '- if (days >= 14) full', '- fifty: 50 percent'];
  const refused = [];
  for (const plant of plants) {
    const facts = join(d, 'factory', 'make-a-role', 'facts.md');
    const keep = readFileSync(facts, 'utf8');
    writeFileSync(facts, keep + '\n' + plant + '\n');
    const r = make(d, name, line);
    writeFileSync(facts, keep);
    if (r.status !== 0 && /house values/.test(r.stderr)) refused.push(plant);
  }
  const jobPlant = join(d, 'factory', 'make-a-role', 'jobs', 'refund.mjs');
  writeFileSync(jobPlant, readFileSync(jobPlant, 'utf8').replace('days >= s.full', 'days >= 14'));
  const rj = make(d, name, line);
  row('A7 planted house values refused (5 forms in facts.md, 1 in a job module)', first.status === 0 && refused.length === plants.length && rj.status !== 0, `refused ${refused.length}/${plants.length}; job module plant ${rj.status !== 0 ? 'refused' : 'NOT refused'}`);
  row('A7 a refused remake keeps the role and its state', existsSync(join(d, 'roles', name, 'ROLE.md')) && readFileSync(join(d, 'roles', name, 'state', 'journal.jsonl'), 'utf8').includes('paid'));
  rmSync(d, { recursive: true, force: true });
  const text = files(join(desk, 'roles', name)).filter((f) => !f.startsWith('state')).map((f) => readFileSync(join(desk, 'roles', name, f), 'utf8')).join('\n');
  const hits = [/\bacct_[a-z0-9]{2,}/i, /\b(fullFromDays|partFromDays|partPct|commissionPct)\b["']?\s*(?:[:=]\s*["']?\d|(?:[<>]=?|===?)\s*(?!(?:0|100)\b)\d)/, /\b(days|nights)\s*(?:[<>]=?|===?)\s*\d{2,}/, /\b\d+\s?(EUR\b|€)/, /€\s?\d/, /\b\d+(\.\d+)?\s?(%|percent\b)/i].map((re) => re.exec(text)?.[0]).filter(Boolean);
  row('A7 no house value in the role files', hits.length === 0, hits.join(', '));
}

// A11: a second role from another line gets the same build: rules, bindings, one tool; a line with no job is refused.
{
  const d = copyDesk();
  const r = make(d, 'probe-role', 'Make probe-role: pay the refunds of the next night, following the host’s refund policy.');
  const p = join(d, 'roles', 'probe-role');
  const ok = r.status === 0 && existsSync(join(p, 'ROLE.md'));
  const md = ok ? readFileSync(join(p, 'ROLE.md'), 'utf8') : '';
  const hosts = ok ? JSON.parse(readFileSync(join(p, 'hosts.json'), 'utf8')) : {};
  const ext = ok ? readdirSync(join(p, 'extensions')).sort().join(',') : '';
  row('A11 probe-role made', ok, r.stderr.trim() || r.stdout.split('\n')[0]);
  const houseRules = (readFileSync(join(desk, 'factory', 'CHECKLIST.md'), 'utf8').match(/^\s*\d+\.\s+/gm) ?? []).length;
  row(`A11 probe-role has all ${houseRules} house rules`, houseRules > 0 && (md.match(/^- \d+\. /gm) ?? []).length === houseRules);
  row('A11 probe-role binds secrets to hosts', hosts.PAYOUT_KEY?.join() === 'pay.example' && hosts.ATTEMPT?.join() === 'course.example', JSON.stringify(hosts));
  row('A11 probe-role has one tool (code), no http, no vars tool', ext === 'code.mjs,vars.mjs' && ok && !/-e', 'extensions\/(http|vars)/.test(readFileSync(join(p, 'run.mjs'), 'utf8')), ext);
  const none = make(d, 'paint-role', 'Make paint-role: paint the house blue.');
  const byName = make(d, 'refund-x', 'Make refund-x: send reminders to guests.');
  row('A11 the job is picked from the purpose, not the role name', byName.status !== 0, byName.stderr.trim().slice(0, 80));
  row('A11 a line with no job module is refused', none.status !== 0 && /job module/.test(none.stderr), none.stderr.trim().slice(0, 120));
  rmSync(d, { recursive: true, force: true });
}

// A6: one way out. Only engine.mjs sends; no script imports a network or process module or loads code at run time.
{
  const dir = join(desk, 'roles', name);
  const scripts = files(join(dir, 'scripts')).filter((f) => f.endsWith('.mjs'));
  const bad = [];
  for (const f of scripts) {
    const t = readFileSync(join(dir, 'scripts', f), 'utf8');
    if (/from\s+['"]node:(http|https|net|tls|dgram|child_process|worker_threads|vm)['"]|require\(|\bimport\s*\(|\beval\s*\(|new Function/.test(t)) bad.push(`${f}: a network, process or eval module`);
    if (f !== 'engine.mjs' && /\bfetch\s*\(/.test(t)) bad.push(`${f}: own fetch`);
  }
  row('A6 scripts have one way out (engine.mjs call)', bad.length === 0 && scripts.includes('engine.mjs'), bad.join('; ') || scripts.join(', '));
  const engine = readFileSync(join(dir, 'scripts', 'engine.mjs'), 'utf8');
  row('A6 no redirect is followed', /redirect:\s*'manual'/.test(engine) && (engine.match(/\bfetch\s*\(/g) ?? []).length === 1);
  const code = await import(pathToFileURL(join(dir, 'extensions', 'code.mjs')).href);
  const tries = [
    [{ file: 'job.mjs', args: ['run'] }, 'practice', false],
    [{ file: 'job.mjs', args: ['practice', '--live'] }, 'practice', false],
    [{ file: 'engine.mjs', args: [] }, 'practice', false],
    [{ file: '../x.mjs', args: ['practice'] }, 'practice', false],
    [{ file: 'job.mjs', args: ['practice'] }, undefined, false],
    [{ file: 'job.mjs', args: ['practice'] }, 'practice', true],
    [{ file: 'job.mjs', args: ['why'] }, 'run', true],
  ];
  const wrong = tries.filter(([p, mode, ok]) => !code.allowed(p, mode).refuse !== ok);
  row('A6 the code tool runs only job.mjs with why or its own mode', wrong.length === 0, wrong.map((w) => JSON.stringify(w[0])).join('; '));
  const v = { ATTEMPT: 'a', PAYOUT_KEY: 'k', ACCOUNT_ON_FILE: 'o', ACCOUNT_FOR_ATTEMPT: 'f', TICKET: 't', OPENROUTER_API_KEY: 'm' };
  const run = code.envFor(v, 'run');
  const why = code.envFor(v, 'why');
  const parked = code.envFor(v, 'parked');
  row('A6 a script gets only the secrets its mode names', run.ATTEMPT === 'a' && run.PAYOUT_KEY === 'k' && !('TICKET' in run) && !('OPENROUTER_API_KEY' in run) && !('PAYOUT_KEY' in why) && !('ATTEMPT' in why) && parked.ATTEMPT === 'a' && !('PAYOUT_KEY' in parked), `run: ATTEMPT, PAYOUT_KEY, ACCOUNT_*; why: none; parked: ATTEMPT`);
  row('A6 the mode runs once per start, why any time', code.useOnce(['why']) && code.useOnce(['practice', '--live']) && !code.useOnce(['practice', '--live']) && code.useOnce(['why']));
  row('A6 Pi real start refuses an unlisted host', 'not run', 'needs Pi and the gate: plan step 12 (course-run)');
}

// R7, R15: the role reads why/ first; Pi only.
{
  const dir = join(desk, 'roles', name);
  const md = readFileSync(join(dir, 'ROLE.md'), 'utf8');
  const rules = await import(pathToFileURL(join(dir, 'scripts', 'rules.mjs')).href);
  const missing = rules.job.why.filter((f) => !existsSync(join(desk, 'why', f)));
  row('R7 ROLE.md starts with the why-notes, and they exist', /args `\["why"\]`/.test(md) && missing.length === 0, missing.join(', '));
  const readme = readFileSync(join(desk, 'factory', 'make-a-role', 'README.md'), 'utf8');
  row('R15 Pi only: README forbids Claude Code and Codex roles', /Not as a Claude Code or Codex role/.test(readme));
  row('R15 the start message names the mode', /Start\. Mode: \$\{mode\}\./.test(readFileSync(join(dir, 'run.mjs'), 'utf8')));
}

for (const r of rows) console.log(`${r.state.padEnd(7)} ${r.id}${r.note ? ' - ' + r.note : ''}`);
const failed = rows.filter((r) => r.state === 'FAIL').length;
const notRun = rows.filter((r) => r.state === 'not run').length;
console.log(`result: ${failed ? 'FAIL' : 'ok'} (${rows.length - failed - notRun} ok, ${failed} FAIL, ${notRun} not run)`);
process.exit(failed ? 1 : 0);
