// code: the role's only tool. It runs scripts/job.mjs with one of two argument sets: the mode this role was started
// with (ROLE_MODE, set by run.mjs from its own argument, not by the model) or "why". Any other file or argument is
// refused. The script gets the OS basics and only the secrets scripts/contract.json names; every vars.json value is
// masked in what the model sees. (Factory rules 1 and 2; plan D3: no http tool, no vars tool.)
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVars } from './vars.mjs';

const ROLE = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPTS = join(ROLE, 'scripts');
const TIMEOUT_MS = 170_000;
const MAX_OUT = 20_000;
const BASICS = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|USER|USERNAME|LOGNAME|SHELL|TERM|LANG|LC_[A-Z]+|TZ|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR|HTTPS?_PROXY|NO_PROXY|NODE_USE_ENV_PROXY)$/i;

/** The argument list this call may run, or a reason it may not. */
export function allowed(p, mode = process.env.ROLE_MODE) {
  if (!p || p.file !== 'job.mjs') return { refuse: `only job.mjs may run (asked: ${p?.file})` };
  const args = Array.isArray(p.args) ? p.args : [];
  if (args.length === 1 && args[0] === 'why') return { args: ['why'] };
  if (args.length === 1 && mode && args[0] === mode) return { args: [mode, '--live'] };
  return { refuse: `the arguments must be ["why"] or ["${mode ?? '<no mode>'}"] (asked: ${JSON.stringify(args)})` };
}

export function envFor(vars = loadVars(), mode = 'why') {
  const names = JSON.parse(readFileSync(join(SCRIPTS, 'contract.json'), 'utf8')).secrets?.[mode] ?? [];
  const basics = Object.fromEntries(Object.entries(process.env).filter(([k]) => BASICS.test(k)));
  return { ...basics, ...Object.fromEntries(names.filter((n) => n in vars).map((n) => [n, vars[n]])) };
}

export const maskAll = (text, vars = loadVars()) => Object.entries(vars).reduce((s, [k, v]) => (v && v.length >= 4 ? s.split(v).join(`<${k}>`) : s), String(text));

// The mode's job runs once per start of the role (code review 8): a second call would start the phase again.
let used = false;
export const useOnce = (args) => {
  if (args[0] === 'why') return true;
  if (used) return false;
  used = true;
  return true;
};

export default function (pi) {
  pi.registerTool({
    name: 'code',
    label: 'code',
    description: 'Runs scripts/job.mjs. Arguments: ["why"] to read the notes the job rests on, or [the mode from the start message] to do the job. Returns the script’s short summary.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['file', 'args'],
      properties: { file: { type: 'string', enum: ['job.mjs'] }, args: { type: 'array', items: { type: 'string' } } },
    },
    async execute(_id, p, signal) {
      const a = allowed(p);
      if (a.refuse) return { content: [{ type: 'text', text: `refused: ${a.refuse}` }], details: { failed: true } };
      if (!useOnce(a.args)) return { content: [{ type: 'text', text: 'refused: the job already ran once in this start; report its summary. A new start of the role is the human’s call.' }], details: { failed: true } };
      const vars = loadVars();
      const text = await new Promise((done) => {
        const child = spawn(process.execPath, [join(SCRIPTS, 'job.mjs'), ...a.args], { cwd: SCRIPTS, env: envFor(vars, a.args[0]), stdio: ['ignore', 'pipe', 'pipe'], signal, timeout: TIMEOUT_MS });
        let t = '';
        child.stdout.on('data', (d) => (t += d));
        child.stderr.on('data', (d) => (t += d));
        child.on('error', (e) => done(`could not run: ${e.message}`));
        child.on('close', (code) => done(`exit ${code}\n${t.length > MAX_OUT ? `${t.slice(0, MAX_OUT)}\n…(cut)` : t}`));
      });
      return { content: [{ type: 'text', text: maskAll(text, vars) }], details: {} };
    },
  });
}
