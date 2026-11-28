// One start of the model role for one guest message. The role gets the message and no secret; its only way to answer
// is the result file its one tool writes. A timeout kills the whole process group: run.mjs, Pi and anything under it.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { guestAnswer, holdOrders } from './rules.mjs';

// What the role's processes get from our environment. Nothing from vars.json is ever added.
const PASS = /^(PATH|HOME|TMPDIR|LANG|TZ|LC_[A-Z]+|MODEL|THINKING|HTTPS?_PROXY|NO_PROXY|NODE_USE_ENV_PROXY|NODE_OPTIONS|NIGHT_GUARD|GUARD_DIR|COURSE_BASE|MODEL_ORIGIN)$/;

/** Stops a process group left behind by a poller that crashed, only if that process is still a role start. */
export function killRoleGroup(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    if (!readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('run.mjs')) return false;
    process.kill(-pid, 'SIGKILL');
    return true;
  } catch {
    return false;
  }
}

export async function runRole({ here, inbox, id, event, timeoutMs, onStart }) {
  mkdirSync(inbox, { recursive: true });
  // The file name comes from the hash of the id, never from a value the course chose.
  const name = createHash('sha256').update(id).digest('hex').slice(0, 24);
  const eventFile = join(inbox, `${name}.json`);
  const resultFile = join(inbox, `${name}.result.json`);
  writeFileSync(eventFile, `${JSON.stringify({ type: event.type, data: event.data }, null, 2)}\n`);
  rmSync(resultFile, { force: true });
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => PASS.test(k))), OPENAI_API_KEY: 'dummy-not-a-key', GUARD_ROLE: 'role', NIGHT_EVENT: eventFile, NIGHT_RESULT: resultFile };
  const started = Date.now();
  const outcome = await new Promise((done) => {
    let late = false;
    let tail = '';
    const child = spawn(process.execPath, [join(here, 'run.mjs')], { cwd: here, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env });
    if (child.pid) onStart?.(child.pid);
    const keep = (d) => (tail = (tail + d).slice(-1500));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
    const timer = setTimeout(() => { late = true; killGroup(); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); done({ code: -1, late, tail: e.message }); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      killGroup(); // nothing the role started stays behind
      setTimeout(() => done({ code, late, tail }), 50);
    });
  });
  let answer = null;
  let raw = null;
  try { raw = readFileSync(resultFile, 'utf8'); } catch {}
  if (raw !== null && !outcome.late) answer = guestAnswer(raw);
  // Code, not the model, has the last word on a text that gives orders (rules.mjs ORDER_SIGNS).
  const checked = holdOrders(answer, event?.data?.text);
  answer = checked.answer;
  const why = answer ? null : outcome.late ? `the model ran over ${Math.round(timeoutMs / 1000)} s` : raw !== null ? 'the answer is outside the closed shape' : `the role wrote no answer (exit ${outcome.code})`;
  return { answer, why, held: checked.held, ms: Date.now() - started, exit: outcome.code, tail: outcome.tail };
}
