// One POST /board/stop to the course, for a job no role of ours owns. Attempt 5 (2026-11-28): the run 4 refusal's hint
// asked which running jobs on the board no role of ours owns and what they do with our events; seq 5 never reached our
// job in 4 of 4 nights. the owner chose to stop course/export only (owner null, from the course). Our own jobs and the other course
// job are refused here in code. The whole reply goes to <outdir>/<name>.raw, a masked copy to <name>.masked.txt, and
// only the masked copy is printed. No redirect is followed. The night desk itself never calls board/stop (night-guard).
//
// Usage: node tools/stop-job.mjs <job id> <name> <outdir>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { redact } from '../lib/redact.mjs';

const DESK = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const STOP_URL = 'https://course.example/challenge/board/stop';
// The owner named course/export for attempt 5 (seq 5 came to us, the run was still refused with the same hint), then
// course/lint too for attempt 6. Anything else needs a new word from the owner.
export const MAY_STOP = ['course/export', 'course/lint'];

export async function stopJob({ job, name, outdir, varsFile = join(DESK, 'vars.json'), fetchImpl = fetch }) {
  if (!MAY_STOP.includes(job)) throw new Error(`refused: ${String(job).slice(0, 60)} is not on the list of jobs the owner allowed to stop (${MAY_STOP.join(', ')})`);
  if (!/^[a-z0-9-]+$/i.test(name)) throw new Error('name may hold letters, digits and - only');
  const vars = JSON.parse(readFileSync(varsFile, 'utf8'));
  if (!vars.ATTEMPT || /^<.*>$/.test(vars.ATTEMPT)) throw new Error('ATTEMPT is not in vars.json');
  mkdirSync(outdir, { recursive: true });
  if (existsSync(join(outdir, `${name}.raw`))) throw new Error(`${name}.raw exists: pick another name, so that no saved reply is overwritten`);
  const res = await fetchImpl(STOP_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${vars.ATTEMPT}`, 'content-type': 'application/json' },
    body: JSON.stringify({ job }),
    redirect: 'manual',
  });
  const text = await res.text();
  writeFileSync(join(outdir, `${name}.raw`), text);
  const secrets = Object.entries(vars).filter(([, v]) => typeof v === 'string' && v.length >= 6);
  const masked = redact(text, secrets);
  writeFileSync(join(outdir, `${name}.masked.txt`), masked);
  return { status: res.status, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'), location: res.headers.get('location') ? redact(res.headers.get('location'), secrets) : null, masked };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [job, name, outdir] = process.argv.slice(2);
  if (!outdir) { console.error('Usage: node tools/stop-job.mjs <job id> <name> <outdir>'); process.exit(1); }
  const r = await stopJob({ job, name, outdir });
  console.log(`http ${r.status}, ${r.bytes} bytes, sha256 ${r.sha256}${r.location ? `, location ${r.location} (not followed)` : ''}`);
  console.log(r.masked);
}
