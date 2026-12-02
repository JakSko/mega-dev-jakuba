// Starts the role once for one mode: node run.mjs <practice|run|parked|finish>. The Pi coding agent runs with one
// tool (extensions/code.mjs) and ROLE.md as its system prompt. The mode goes into the start message and into
// ROLE_MODE, which the code tool checks, so the model cannot start another mode. MODEL picks the model.
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODES = ['practice', 'run', 'parked', 'finish'];
const mode = process.argv[2];
if (!MODES.includes(mode)) {
  console.error(`Usage: node run.mjs <${MODES.join('|')}>`);
  process.exit(1);
}
if (process.env.MODEL && !/^[\w./:@-]+$/.test(process.env.MODEL)) {
  console.error('MODEL may hold letters, digits and . / : @ - _ only.');
  process.exit(1);
}
const args = ['-p', '--no-session', '--no-builtin-tools', '--no-extensions', '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-mcp',
  '-e', 'extensions/code.mjs', '--system-prompt', 'ROLE.md', ...(process.env.MODEL ? ['--model', process.env.MODEL] : []), `Start. Mode: ${mode}.`];
const win = process.platform === 'win32';
const child = spawn(win ? 'pi.cmd' : 'pi', win ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args, {
  cwd: dirname(fileURLToPath(import.meta.url)),
  env: { ...process.env, ROLE_MODE: mode },
  stdio: ['ignore', 'inherit', 'inherit'],
  shell: win,
});
child.on('error', (e) => {
  console.error(`Could not start pi: ${e.message}`);
  process.exit(1);
});
child.on('close', (code) => process.exit(code ?? 1));
