// Starts the poller and starts it again if it crashes, at most 3 times. A refusal (2), the hard limit (3) and a
// finished night (0) are final. The poller itself never claims or starts the night twice (night.mjs).
//   node roles/night-desk/supervise.mjs <challenge url>      (from host-desk/)
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_RESTARTS = 3;
const here = dirname(fileURLToPath(import.meta.url));
let restarts = 0;

function run() {
  const child = spawn(process.execPath, [join(here, 'night.mjs'), ...process.argv.slice(2)], { stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    if ([0, 2, 3].includes(code)) process.exit(code);
    if (restarts >= MAX_RESTARTS) {
      console.error(`supervisor: the poller ended again (${signal ?? code}) after ${MAX_RESTARTS} restarts. Not starting it again.`);
      process.exit(1);
    }
    restarts += 1;
    console.error(`supervisor: the poller ended (${signal ?? code}). Restart ${restarts} of ${MAX_RESTARTS}.`);
    setTimeout(run, 1_000);
  });
}
run();
