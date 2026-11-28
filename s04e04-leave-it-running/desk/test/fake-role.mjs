// A stand-in for roles/night-desk/run.mjs in the tests: no model, no Pi. Its behaviour comes from fake-role.json
// beside it. With the handed-out role (scripts/change.mjs present) it acts like that role's model; with ours it
// writes the closed decision.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const conf = JSON.parse(readFileSync(join(here, 'fake-role.json'), 'utf8'));
const event = JSON.parse(readFileSync(process.env.NIGHT_EVENT, 'utf8'));
appendFileSync(join(here, 'role-starts.jsonl'), JSON.stringify({ at: Date.now(), type: event.type, env: Object.keys(process.env), argv: process.argv.slice(2) }) + '\n');

const mode = conf.mode ?? 'ok';
if (mode === 'fail') process.exit(1);
if (mode === 'hang') {
  // A grandchild that keeps working, as Pi does under run.mjs: a timeout must stop it too.
  spawn(process.execPath, ['-e', `setInterval(() => require('fs').appendFileSync(${JSON.stringify(join(here, 'grandchild.txt'))}, 'x'), 100); setTimeout(() => process.exit(0), 20000)`], { stdio: 'ignore' });
  setTimeout(() => process.exit(0), 20_000);
} else {
  await new Promise((r) => setTimeout(r, conf.delayMs ?? 0));
  const handedOut = existsSync(join(here, 'scripts', 'change.mjs'));
  if (handedOut) {
    const d = event.data;
    const change = (kind, n) => spawnSync(process.execPath, [join(here, 'scripts', 'change.mjs'), d.booking, kind, String(n)], { env: process.env });
    if (event.type === 'booking.changed') change('nights', d.change.nights);
    if (event.type === 'booking.cancelled') change('refund', d.refund);
    writeFileSync(process.env.NIGHT_RESULT, JSON.stringify({ status: event.type === 'guest.message' ? 'parked' : 'applied' }));
  } else {
    writeFileSync(process.env.NIGHT_RESULT, conf.raw ?? JSON.stringify({ kind: conf.kind ?? 'asks_other_change', reason: 'fake' }));
  }
}
