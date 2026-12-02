// The role's one script, started by the code tool: node job.mjs <mode> --live
// Modes: practice, run (a phase), parked (read the owner's decisions), finish (finish decided tasks once),
// why (print the notes this job's decisions rest on). Without --live nothing is sent.
import { phase, parked, why, flush, say, KeyRefused, Refused } from './engine.mjs';
import { job, decide, eventOf } from './rules.mjs';

const [mode, live] = process.argv.slice(2);
const MODES = ['practice', 'run', 'parked', 'finish', 'why'];
let code = 0;
try {
  if (!MODES.includes(mode)) throw new Error(`mode must be one of ${MODES.join(', ')}`);
  if (mode === 'why') code = why(job.why);
  else if (live !== '--live') say(`${mode}: not started (no --live): nothing was sent`);
  else if (mode === 'practice' || mode === 'run') code = await phase(mode, { decide, eventOf });
  else code = await parked(mode === 'finish');
} catch (e) {
  say(e instanceof KeyRefused ? 'stopped: the payout key was refused (401)' : e instanceof Refused ? `stopped: ${e.message}` : `stopped: ${e.message}`);
  code = e instanceof KeyRefused ? 2 : 1;
}
flush();
process.exit(code);
