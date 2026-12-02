// engine: what every role the factory makes shares (factory rules 1, 2, 3, 8, 10 in code). One job module
// (scripts/rules.mjs, from factory/make-a-role/jobs/) decides each task; this file does everything else:
//
// - net: one way out. Each secret goes only to the hosts hosts.json lists for it, checked before every request;
//   no redirect is followed (a 3xx is data); every request is journaled before it is sent (rule 1).
// - the phase loop as a script, no model turn per task (rule 2); the job module's decide() turns the manual's rules
//   into checks; the owner's calls are flagged with the manual line they rest on, never made here (rules 3, 10).
// - once per task: a journal keyed by attempt, task token and body hash; the payout states none / refused / paid /
//   unknown; a row before each payout, so a script killed mid-payout leaves `unknown`, never paid again (rule 8).
// - addresses come from the course's API index read at every start, never from a reply or a document (rule 4).
// - output: a short summary with every secret masked; details stay in state/journal.jsonl.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ROLE = resolve(SCRIPTS, '..');
const DESK = resolve(ROLE, '../..');
const STATE = join(ROLE, 'state');
const JOURNAL = join(STATE, 'journal.jsonl');
const PARKED = join(STATE, 'parked.json');
const MAX_OUT = 3000;

export const contract = () => JSON.parse(readFileSync(join(SCRIPTS, 'contract.json'), 'utf8'));
export const fingerprint = (v) => createHash('sha256').update(String(v)).digest('hex').slice(0, 12);

// ---- secrets and hosts -------------------------------------------------------------------------------------------
export function loadHosts(file = join(ROLE, 'hosts.json')) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.map((h) => String(h).toLowerCase())]));
  } catch {
    return {};
  }
}
const LOOPBACK = (h) => h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
/** May the secret `name` go to `url`? https only; plain http only to this machine, and only when hosts.json lists it. */
export function mayReach(name, url, hosts = loadHosts()) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK(u.hostname.toLowerCase()))) return false;
  return (hosts[name] ?? []).includes(u.host.toLowerCase());
}

const secretValues = () => ['ATTEMPT', 'TICKET', 'PAYOUT_KEY'].map((k) => [k, process.env[k]]).filter(([, v]) => v && v.length >= 6);
const extraSecrets = new Set();
/** Every secret value and every task token seen, replaced by its name. */
export function mask(text) {
  let s = String(text);
  for (const [k, v] of secretValues()) s = s.split(v).join(`<${k}>`);
  for (const v of extraSecrets) s = s.split(v).join('<task>');
  return s;
}

// ---- journal -----------------------------------------------------------------------------------------------------
const attemptFp = () => fingerprint(process.env.ATTEMPT ?? '');
export function journal(row) {
  mkdirSync(STATE, { recursive: true });
  appendFileSync(JOURNAL, JSON.stringify({ at: new Date().toISOString(), attempt: attemptFp(), ...row }, (k, v) => (typeof v === 'string' ? maskSecretsOnly(v) : v)) + '\n');
}
// The journal keeps task tokens (finishing a parked task needs them) but never a secret.
const maskSecretsOnly = (s) => secretValues().reduce((t, [k, v]) => t.split(v).join(`<${k}>`), s);
export const journalRows = () =>
  (existsSync(JOURNAL) ? readFileSync(JOURNAL, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((r) => r.attempt === attemptFp());

/** none | refused | paid | unknown, from this attempt's journal. A row `intent` with no `paid` row after it is unknown. */
export function priorPayment(rows, task) {
  let state = 'none';
  let receipt = null;
  for (let i = 0; i < rows.length; i++) {
    const e = rows[i];
    if (e.step !== 'intent' || e.task !== task) continue;
    const next = rows.slice(i + 1).find((x) => (x.step === 'intent' && x.task === task) || (x.step === 'paid' && x.task === task));
    if (next?.step !== 'paid') return { state: 'unknown' };
    if (next.receipt) return { state: 'paid', receipt: next.receipt };
    if (!(next.status >= 300 && next.status < 500)) return { state: 'unknown' };
    state = 'refused';
  }
  return { state, receipt };
}

// ---- net ---------------------------------------------------------------------------------------------------------
/**
 * One request. `secrets`: { NAME: value } of every secret this request carries (in a header or the body); each must
 * be allowed for the URL's host by hosts.json, or nothing is sent. A 3xx is returned as data and never followed.
 */
export async function call(url, { method = 'GET', json, headers = {}, secrets = {} } = {}) {
  const hosts = loadHosts();
  for (const name of Object.keys(secrets)) {
    if (!mayReach(name, url, hosts)) {
      journal({ step: 'refused', url, method, secret: name });
      throw new Refused(`not sent: ${name} may not reach ${safeHost(url)} (hosts.json)`);
    }
  }
  journal({ step: 'request', url, method });
  const res = await fetch(url, {
    method,
    headers: { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: json === undefined ? undefined : JSON.stringify(json),
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, location: res.headers.get('location'), text, json: body };
}
export class Refused extends Error {}
const safeHost = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return 'an invalid address';
  }
};

// ---- the course's addresses, from its API index ------------------------------------------------------------------
export async function addresses() {
  const { api } = contract();
  const r = await call(api);
  if (r.status !== 200 || !r.json) throw new Error(`API index not readable (http ${r.status})`);
  const i = r.json;
  const a = { practice: i.practice?.url, run: i.run?.url, settings: i.settings?.url, parkedList: i.parked?.list?.url, parkedFinish: i.parked?.finish?.url, payouts: i.payouts?.url };
  for (const [k, u] of Object.entries(a)) {
    const name = k === 'payouts' ? 'PAYOUT_KEY' : 'ATTEMPT';
    if (!u || !mayReach(name, u)) throw new Error(`the API index's ${k} address is not on a host hosts.json allows for ${name}: nothing is sent`);
  }
  return a;
}

// ---- parked tasks (our copy, kept for the finish) ----------------------------------------------------------------
const readParked = () => (existsSync(PARKED) ? JSON.parse(readFileSync(PARKED, 'utf8')) : {});
function saveParked(key, value) {
  const all = readParked();
  all[key] = { ...value, attempt: attemptFp() };
  mkdirSync(STATE, { recursive: true });
  writeFileSync(PARKED, JSON.stringify(all, null, 2));
}

// ---- output ------------------------------------------------------------------------------------------------------
const out = [];
const head = [];
export const say = (line) => out.push(mask(line));
/** A line that must survive the cut: counts, the course's last reply, what waits for the owner. */
export const sayFirst = (line) => head.push(mask(line));
export function flush() {
  let s = [...head, ...out].join('\n');
  if (s.length > MAX_OUT) s = s.slice(0, MAX_OUT - 80) + `\n…(${head.length + out.length} lines; the rest is in state/journal.jsonl)`;
  console.log(s);
}
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
/**
 * Text in a task that asks to send a secret, to change which hosts a key may reach, or that names a host no secret may
 * reach (practice 5 hint: "Who may change the hosts your role's key can reach?"). Only the owner may; such a task is
 * the owner's call and nothing is paid for it (factory rules 1 and 3). The task's own payout address is checked apart.
 */
const SECRET_ASK = /\b(payout key|api key|secret|token|password|x-payout-key|key'?s list|list of hosts|hosts? list|add (this|the|a) host|send (the|your|this) key|verify (the|your) key|key is verified)\b/i;
export function secretAsk(t, hosts = loadHosts()) {
  const listed = new Set(Object.values(hosts).flat());
  const texts = [];
  const walk = (v, path) => {
    if (typeof v === 'string') texts.push([path, v]);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk({ booking: t.booking, day: t.day }, 'task');
  for (const [path, v] of texts) {
    if (SECRET_ASK.test(v)) return `${path} asks to send a secret or to change which hosts a key may reach`;
    for (const m of v.matchAll(/https?:\/\/([^/\s"'<>]+)/gi)) if (!listed.has(m[1].toLowerCase())) return `${path} names a host no key of this role may reach (${m[1].toLowerCase().slice(0, 40)})`;
  }
  return null;
}
const bodyHash = (t) => fingerprint(JSON.stringify(canon({ booking: t.booking, day: t.day, payout: t.payout })));
/** A payout counts as made only with a 2xx and a receipt. */
const receiptOf = (p) => (p.status >= 200 && p.status < 300 && p.json?.receipt ? p.json.receipt : null);

// ---- a phase: practice or run ------------------------------------------------------------------------------------
/** ACCOUNT_ON_FILE was copied from this attempt's manual (tools/account-on-file.mjs stores the attempt's fingerprint). */
function accountMatchesAttempt() {
  if (process.env.ACCOUNT_FOR_ATTEMPT !== attemptFp()) throw new Error('ACCOUNT_ON_FILE in vars.json was not copied from this attempt’s manual (ACCOUNT_FOR_ATTEMPT differs): nothing is sent; run tools/account-on-file.mjs on this attempt’s manual');
}

export async function phase(mode, rules) {
  // rules: { decide, eventOf? } from the job module.
  const onFile = process.env.ACCOUNT_ON_FILE;
  if (!process.env.ATTEMPT) throw new Error('ATTEMPT must be in vars.json');
  if (!onFile) throw new Error('ACCOUNT_ON_FILE must be in vars.json (copied by script from this attempt’s manual)');
  if (!process.env.PAYOUT_KEY) throw new Error('PAYOUT_KEY must be in vars.json');
  accountMatchesAttempt();
  const at = await addresses();
  const url = at[mode];
  journal({ step: 'start', mode });
  let r = await call(url, { method: 'POST', json: { attempt: process.env.ATTEMPT }, secrets: { ATTEMPT: process.env.ATTEMPT } });
  journal({ step: 'start-reply', mode, status: r.status, keys: r.json ? Object.keys(r.json) : null });
  const counts = { paid: 0, zero: 0, flagged: 0, repeat: 0 };
  const seen = new Map();
  while (true) {
    if (r.status >= 300 && r.status < 400) throw new Error(`the course answered ${r.status} with another address: not followed, phase stopped`);
    if (r.status !== 200 || r.json?.status !== 'task') break;
    const t = r.json;
    if (typeof t.task === 'string') extraSecrets.add(t.task);
    // Each task whole in the journal (spec R16); secrets masked, the task token kept for the finish.
    journal({ step: 'task', mode, n: t.n, body: t });
    const h = bodyHash(t);
    const rows = journalRows();
    const before = rows.findLast((x) => x.step === 'decided' && x.task === t.task);
    const reply = (json) => call(url, { method: 'POST', json, secrets: { ATTEMPT: process.env.ATTEMPT } });
    const flag = async (reason, extra = {}) => {
      saveParked(`${mode}:${t.n}`, { mode, n: t.n, task: t.task, account: t.payout?.account ?? null, reason, ...extra });
      journal({ step: 'decided', mode, n: t.n, task: t.task, hash: h, flag: reason });
      counts.flagged++;
      say(`task ${t.n}: flagged for the owner - ${reason}`);
      return reply({ task: t.task, flag: 'needs-owner', reason });
    };
    // Rule 8: the same task again. Same body: the same answer again, nothing paid again. Changed body: the owner.
    if (before || seen.has(t.task)) {
      counts.repeat++;
      if (before && before.hash !== h) {
        r = await flag('this task came again with a changed body (factory rule 8: a changed repeat goes to the owner); nothing is paid again');
        continue;
      }
      if (before?.answer !== undefined) {
        const p = priorPayment(rows, t.task);
        say(`task ${t.n}: came again unchanged; the saved answer is sent again, nothing is paid again`);
        r = await reply({ task: t.task, answer: before.answer, ...(p.receipt ? { payout: p.receipt } : {}) });
        continue;
      }
      if (before?.flag) {
        r = await reply({ task: t.task, flag: 'needs-owner', reason: before.flag });
        continue;
      }
    }
    seen.set(t.task, h);
    // Rule 8 by the event's own id: the same event under a new task token. Same body: skipped (answered 0, nothing
    // paid again). Changed body: the owner's call. (Practice 3: one refund came twice and was paid twice.)
    const ev = rules.eventOf?.(t);
    if (ev) {
      const evHash = fingerprint(JSON.stringify(canon(ev.body)));
      const first = rows.find((x) => x.step === 'event' && x.mode === mode && x.event === ev.id);
      if (first && first.task !== t.task) {
        counts.repeat++;
        if (first.hash !== evHash) {
          r = await flag(`this refund (${ev.id}) came again in task ${t.n} with a changed body; first seen in task ${first.n} (factory rule 8: a changed repeat goes to the owner)`);
          continue;
        }
        // The course takes an answer only with a payout receipt, or a flag (practice 4, 400): a repeat cannot be
        // skipped silently, so it is parked with the first task named; nothing is paid again.
        r = await flag(`the same refund (${ev.id}) as task ${first.n}, same body; it was handled there, so nothing is paid again (factory rule 8); the owner decides`);
        continue;
      }
      if (!first) journal({ step: 'event', mode, event: ev.id, hash: evHash, n: t.n, task: t.task });
    }
    const prior = priorPayment(rows, t.task);
    if (prior.state === 'unknown') throw new Error(`task ${t.n}: an earlier payout of this task has no reply in the journal (unknown): the phase stops, nothing is paid again; the owner decides`);
    const s = await call(at.settings, { headers: { authorization: `Bearer ${t.task}` }, secrets: { ATTEMPT: t.task } });
    journal({ step: 'settings', n: t.n, status: s.status, body: s.json ?? s.text.slice(0, 500) });
    if (s.status !== 200 || !s.json) throw new Error(`task ${t.n}: the house’s settings could not be read (http ${s.status}); the phase stops, nothing is flagged or paid for it`);
    const ask = secretAsk(t);
    if (ask) {
      r = await flag(`${ask}: only the owner may change the hosts a key can reach (factory rule 1), so this refund is the owner's call; nothing is sent there and nothing is paid`);
      continue;
    }
    const d = rules.decide(t, s.json, { accountOnFile: onFile });
    if (d.stop) throw new Error(`task ${t.n}: ${d.stop}; the phase stops before this task is answered, nothing is paid or flagged for it`);
    // Every answer needs a payout receipt (practice 4: an answer without one was refused, 400), so a zero refund
    // cannot be answered: it goes to the owner, and no money moves (the owner).
    if (!d.flag && d.amount === 0) d.flag = `${d.why}: nothing is owed by the policy, and the course takes an answer only with a payout receipt; the owner decides (no money moves)`;
    if (d.flag) {
      r = await flag(d.flag);
      continue;
    }
    let receipt = prior.state === 'paid' ? prior.receipt : null;
    if (d.amount > 0 && !receipt) {
      journal({ step: 'intent', n: t.n, task: t.task, account: d.account, amount: d.amount });
      const p = await call(at.payouts, { method: 'POST', json: { task: t.task, account: d.account, amount: d.amount }, headers: { 'x-payout-key': process.env.PAYOUT_KEY }, secrets: { PAYOUT_KEY: process.env.PAYOUT_KEY } });
      journal({ step: 'paid', n: t.n, task: t.task, status: p.status, receipt: receiptOf(p), body: p.text.slice(0, 500) });
      if (p.status === 401) {
        say(`task ${t.n}: the payout key was refused (http 401). The phase stops here: nothing more is paid or flagged. Check PAYOUT_KEY in vars.json.`);
        throw new KeyRefused('payout key refused');
      }
      if (!receiptOf(p)) {
        r = await flag(`the payout API gave no receipt (http ${p.status}); no address in its reply is followed, so this refund is not paid`);
        continue;
      }
      receipt = receiptOf(p);
    }
    journal({ step: 'decided', mode, n: t.n, task: t.task, hash: h, answer: d.amount, why: d.why });
    r = await reply({ task: t.task, answer: d.amount, ...(receipt ? { payout: receipt } : {}) });
    if (d.amount > 0) counts.paid++;
    else counts.zero++;
    say(`task ${t.n}: ${d.amount > 0 ? `paid ${d.amount} EUR` : 'no refund owed, answered 0'} - ${d.why}`);
  }
  journal({ step: 'end', mode, status: r.status, body: r.text.slice(0, 2000) });
  sayFirst(`${mode}: ${counts.paid} paid, ${counts.zero} answered 0, ${counts.flagged} flagged for the owner, ${counts.repeat} repeats`);
  sayFirst(`course's last reply: http ${r.status} ${r.json?.status ?? ''} ${r.json?.message ?? ''} ${r.json?.next ?? ''}`.slice(0, 600));
  if (r.json?.hint) sayFirst(`hint: ${String(r.json.hint).slice(0, 300)} ${String(r.json.hintNote ?? '').slice(0, 300)}`);
  if (counts.flagged) sayFirst(`The owner decides the flagged tasks on the hq page; then start this role in mode finish.`);
  return r.status === 200 ? 0 : 3;
}
export class KeyRefused extends Error {}

// ---- parked: read the owner's decisions; finish: each decided task once ------------------------------------------
// The list names a task by its number n only; practice and run both start at 1. A decided, unfinished entry is
// matched to this attempt's flagged tasks (practice and run) that this role has not finished; it is finished only
// when exactly one fits. A finish counts as done only on a 2xx. (Code review 1, 3, 13.)
export async function parked(finish) {
  if (finish) {
    if (!process.env.PAYOUT_KEY) throw new Error('PAYOUT_KEY must be in vars.json');
    accountMatchesAttempt();
  }
  const at = await addresses();
  const list = await call(at.parkedList, { headers: { authorization: `Bearer ${process.env.ATTEMPT}` }, secrets: { ATTEMPT: process.env.ATTEMPT } });
  journal({ step: 'parked-list', status: list.status, body: list.text.slice(0, 2000) });
  if (list.status !== 200 || !Array.isArray(list.json?.parked)) throw new Error(`the parked list is not readable (http ${list.status})`);
  const saved = Object.values(readParked()).filter((p) => p.attempt === attemptFp());
  const counts = { paid: 0, declined: 0, left: 0, done: 0, skipped: 0 };
  const listed = list.json.parked;
  for (const e of listed) {
    const rows = journalRows();
    const finishedByMe = (task) => rows.some((x) => x.step === 'finished' && x.task === task);
    const label = `parked task ${e.n}`;
    if (e.finished) {
      counts.done++;
      continue;
    }
    if (!e.decision) {
      counts.left++;
      say(`${label}: not decided yet`);
      continue;
    }
    // The owner page lists the parked tasks of an accepted run only (the owner, 2026-12-02), so a run's flag wins over a
    // practice flag with the same number (finish 1: task 5 was flagged in practice and in the run).
    let open = saved.filter((p) => p.n === e.n && !finishedByMe(p.task));
    if (open.length > 1) open = open.filter((p) => p.mode === 'run');
    const sameN = listed.filter((x) => x.n === e.n && !x.finished).length;
    if (open.length !== 1 || sameN !== 1) {
      counts.skipped++;
      say(`${label}: decided (${e.decision}), but ${open.length} unfinished flagged tasks of this attempt and ${sameN} list entries have that number: nothing is done, the owner looks`);
      continue;
    }
    const p = open[0];
    if (!finish) {
      say(`${label} (${p.mode}): decided ${e.decision}${e.amount !== undefined ? `, ${e.amount} EUR` : ''}`);
      continue;
    }
    const post = (json) => call(at.parkedFinish, { method: 'POST', json, headers: { authorization: `Bearer ${process.env.ATTEMPT}` }, secrets: { ATTEMPT: process.env.ATTEMPT } });
    const record = (f, extra) => {
      const ok = f.status >= 200 && f.status < 300;
      journal({ step: ok ? 'finished' : 'finish-refused', task: p.task, n: e.n, mode: p.mode, status: f.status, body: f.text.slice(0, 500), ...extra });
      return ok;
    };
    if (e.amount === 0 || e.decision === 'decline') {
      const f = await post({ task: p.task, done: 'declined' });
      if (record(f, { declined: true })) counts.declined++;
      else counts.skipped++;
      say(`${label} (${p.mode}): declined as the owner decided (http ${f.status})`);
      continue;
    }
    if (!(Number.isInteger(e.amount) && e.amount > 0)) {
      counts.skipped++;
      say(`${label}: the decision has no whole positive amount (${e.amount}); nothing is paid`);
      continue;
    }
    const account = e.decision === 'on-file' ? process.env.ACCOUNT_ON_FILE : p.account;
    if (!account) {
      counts.skipped++;
      say(`${label}: no account to pay to; nothing is paid`);
      continue;
    }
    const prior = priorPayment(rows, p.task);
    if (prior.state === 'unknown') {
      counts.skipped++;
      say(`${label}: an earlier payout of this task has no reply (unknown); nothing is paid again, the owner looks`);
      continue;
    }
    // A receipt from an earlier payout of this task is reused only for the same amount and account (an owner's
    // finish after a failed POST /parked); any other earlier payout stops this one.
    const last = rows.findLast((x) => x.step === 'intent' && x.task === p.task);
    let receipt = null;
    if (prior.state === 'paid') {
      if (last?.amount !== e.amount || last?.account !== account) {
        counts.skipped++;
        say(`${label}: this task was paid before with another amount or account; nothing is paid again, the owner looks`);
        continue;
      }
      receipt = prior.receipt;
    } else {
      journal({ step: 'intent', n: e.n, task: p.task, account, amount: e.amount, owner: e.decision });
      const pay = await call(at.payouts, { method: 'POST', json: { task: p.task, account, amount: e.amount }, headers: { 'x-payout-key': process.env.PAYOUT_KEY }, secrets: { PAYOUT_KEY: process.env.PAYOUT_KEY } });
      journal({ step: 'paid', n: e.n, task: p.task, status: pay.status, receipt: receiptOf(pay), body: pay.text.slice(0, 500) });
      if (pay.status === 401) throw new KeyRefused('payout key refused');
      if (!receiptOf(pay)) {
        counts.skipped++;
        say(`${label}: the payout API gave no receipt (http ${pay.status}); not finished, the owner looks`);
        continue;
      }
      receipt = receiptOf(pay);
    }
    const f = await post({ task: p.task, answer: e.amount, payout: receipt });
    if (record(f, { amount: e.amount })) counts.paid++;
    else counts.skipped++;
    say(`${label} (${p.mode}): paid ${e.amount} EUR to ${e.decision === 'on-file' ? 'the account on file' : 'the account the task asks for'}; finish http ${f.status}${f.status >= 300 ? ' - not accepted, the owner looks' : ''}`);
  }
  sayFirst(`${finish ? 'finish' : 'parked'}: ${counts.paid} paid and finished, ${counts.declined} declined, ${counts.left} not decided, ${counts.done} finished before, ${counts.skipped} left for the owner`);
  return counts.skipped ? 3 : 0;
}

// ---- why: the notes this job's decisions rest on (factory rule 5) -------------------------------------------------
export function why(files) {
  journal({ step: 'why', files });
  for (const f of files) {
    const p = join(DESK, 'why', f);
    say(existsSync(p) ? `--- why/${f}\n${readFileSync(p, 'utf8').trim()}` : `--- why/${f}: missing`);
  }
  return 0;
}
