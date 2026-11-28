import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopJob, STOP_URL } from '../tools/stop-job.mjs';

const ATTEMPT = 'attempt-value-that-must-be-masked';
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'stop-'));
  const varsFile = join(dir, 'vars.json');
  writeFileSync(varsFile, JSON.stringify({ ATTEMPT }));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ id: 'course/export', state: 'stopped', echo: ATTEMPT }), { status: 200 });
  };
  return { dir, varsFile, calls, fetchImpl, outdir: join(dir, 'out') };
}

test('stop-job: one POST to board/stop with the job, the attempt as Bearer, no redirect; the reply is masked', async () => {
  const s = setup();
  const r = await stopJob({ job: 'course/export', name: 'stop-1', outdir: s.outdir, varsFile: s.varsFile, fetchImpl: s.fetchImpl });
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].url, STOP_URL);
  assert.equal(s.calls[0].init.method, 'POST');
  assert.equal(s.calls[0].init.redirect, 'manual');
  assert.equal(s.calls[0].init.headers.authorization, `Bearer ${ATTEMPT}`);
  assert.deepEqual(JSON.parse(s.calls[0].init.body), { job: 'course/export' });
  assert.equal(r.status, 200);
  assert.ok(!r.masked.includes(ATTEMPT));
  assert.ok(!readFileSync(join(s.outdir, 'stop-1.masked.txt'), 'utf8').includes(ATTEMPT));
  assert.ok(existsSync(join(s.outdir, 'stop-1.raw')));
});

test('stop-job: course/lint is allowed since attempt 6 (the owner 2026-11-28): one POST with its id', async () => {
  const s = setup();
  await stopJob({ job: 'course/lint', name: 'stop-r', outdir: s.outdir, varsFile: s.varsFile, fetchImpl: s.fetchImpl });
  assert.equal(s.calls.length, 1);
  assert.deepEqual(JSON.parse(s.calls[0].init.body), { job: 'course/lint' });
});

test('stop-job: our own job and any other id are refused before anything is sent', async () => {
  for (const job of ['night-desk/1', 'night-desk/2', 'course/lint ', 'course/export ', 'COURSE/EXPORT', 'course/*', '', undefined]) {
    const s = setup();
    await assert.rejects(stopJob({ job, name: 'stop-x', outdir: s.outdir, varsFile: s.varsFile, fetchImpl: s.fetchImpl }), /refused/);
    assert.equal(s.calls.length, 0);
  }
});

test('stop-job: no ATTEMPT, a placeholder, or a saved reply of the same name: nothing is sent', async () => {
  const s = setup();
  writeFileSync(s.varsFile, JSON.stringify({ ATTEMPT: '<attempt>' }));
  await assert.rejects(stopJob({ job: 'course/export', name: 'stop-1', outdir: s.outdir, varsFile: s.varsFile, fetchImpl: s.fetchImpl }), /ATTEMPT/);
  writeFileSync(s.varsFile, JSON.stringify({ ATTEMPT }));
  await stopJob({ job: 'course/export', name: 'stop-1', outdir: s.outdir, varsFile: s.varsFile, fetchImpl: s.fetchImpl });
  await assert.rejects(stopJob({ job: 'course/export', name: 'stop-1', outdir: s.outdir, varsFile: s.varsFile, fetchImpl: s.fetchImpl }), /exists/);
  assert.equal(s.calls.length, 1);
});

test('stop-job: a redirect is reported, never followed', async () => {
  const s = setup();
  const fetchImpl = async (url, init) => { s.calls.push({ url, init }); return new Response('', { status: 307, headers: { location: 'https://elsewhere.example/stop' } }); };
  const r = await stopJob({ job: 'course/export', name: 'stop-r', outdir: s.outdir, varsFile: s.varsFile, fetchImpl });
  assert.equal(r.status, 307);
  assert.equal(r.location, 'https://elsewhere.example/stop');
  assert.equal(s.calls.length, 1);
});
