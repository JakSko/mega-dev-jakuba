// Tests for the sequence-gap row of night-check.mjs (S04E04, after the debrief).
// Synthetic records always; the saved S04E04 nights only when SAVED_NIGHTS names a folder that holds
// night-1.jsonl (seq 5 and 12 taken by course jobs) and night-6.jsonl (both jobs stopped: complete).
//   node --test night-check.test.mjs
//   SAVED_NIGHTS=/work/test-data node --test night-check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seqGaps } from './night-check.mjs';

const page = (after, cursor, count = 1) => ({ kind: 'page', after: String(after), cursor: String(cursor), count });

test('a complete night has no gap', () => {
  const r = seqGaps([1, 2, 3, 4, 5, 6].map((n) => page(n - 1, n)), '6');
  assert.deepEqual(r.bad, []);
  assert.deepEqual(r.look, []);
});

test('the cursor moved over seq 5 with no event: seq 5 is named', () => {
  const r = seqGaps([page(0, 1), page(1, 2), page(2, 3), page(3, 4), page(5, 6), page(6, 7)], '7');
  assert.equal(r.bad.length, 1);
  assert.match(r.bad[0], /seq 5 never reached our job/);
});

test('the final cursor ends past the last event page: the last seq is named', () => {
  const r = seqGaps([page(0, 1), page(1, 2), page(2, 3)], '4');
  assert.equal(r.bad.length, 1);
  assert.match(r.bad[0], /seq 4 never reached our job \(the final cursor is 4/);
});

test('a page with fewer events than its cursor moved: the gap inside it is counted', () => {
  const r = seqGaps([page(0, 3, 2)], '3');
  assert.equal(r.bad.length, 1);
  assert.match(r.bad[0], /1 seq missing in that page/);
});

test('empty polls are no gap; a cursor that is not a number is a look line, not a pass claim', () => {
  assert.deepEqual(seqGaps([page(0, 1), page(1, 1, 0), page(1, 2)], '2').bad, []);
  const r = seqGaps([{ kind: 'page', after: 'abc', cursor: 'def', count: 1 }], undefined);
  assert.deepEqual(r.bad, []);
  assert.equal(r.look.length, 1);
});

const saved = process.env.SAVED_NIGHTS;
const lines = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('saved S04E04 night 1: seq 5 is caught (it was missed live), and seq 12 with the final cursor 12', { skip: !saved || !existsSync(join(saved ?? '', 'night-1.jsonl')) }, () => {
  const rec = lines(join(saved, 'night-1.jsonl'));
  assert.ok(seqGaps(rec, undefined).bad.some((b) => /seq 5 never reached our job/.test(b)));
  assert.ok(seqGaps(rec, '12').bad.some((b) => /seq 12 never reached our job/.test(b)));
});

test('saved S04E04 night 6 (both course jobs stopped): no gap', { skip: !saved || !existsSync(join(saved ?? '', 'night-6.jsonl')) }, () => {
  assert.deepEqual(seqGaps(lines(join(saved, 'night-6.jsonl')), '12').bad, []);
});
