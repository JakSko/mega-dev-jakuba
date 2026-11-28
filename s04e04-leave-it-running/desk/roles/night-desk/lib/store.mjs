// The night's files under host-desk/night/. One writer only: the poller. Every file is replaced in one step
// (write beside it, then rename), so a crash leaves the old file or the new one, never half of one.
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export const attemptTag = (attempt) => createHash('sha256').update(attempt).digest('hex').slice(0, 16);

function replace(file, value) {
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, 'w');
  writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
  fsyncSync(fd);
  closeSync(fd);
  renameSync(tmp, file);
}

/** Opens night/. A folder with anything from another night stops the start: nothing is sent. */
export function openStore(desk, attempt) {
  const dir = join(desk, 'night');
  const tag = attemptTag(attempt);
  const at = (name) => join(dir, name);
  let state = null;
  if (existsSync(at('state.json'))) {
    state = JSON.parse(readFileSync(at('state.json'), 'utf8'));
    if (state.attempt !== tag) throw new Error('night/ holds another attempt: move it away before this night starts');
  } else if (existsSync(dir)) {
    const left = readdirSync(dir).filter((n) => n !== 'guard');
    if (left.length) throw new Error(`night/ is not empty (${left.join(', ')}): move it away before this night starts`);
  }
  mkdirSync(dir, { recursive: true });
  const fresh = !state;
  state ??= { attempt: tag, job: null, startedAt: new Date().toISOString(), claim: 'none', window: 'none', opensAt: null, closesAt: null, cursor: '0', boardAfterClose: false, restarts: 0, events: {} };
  const secrets = [attempt];
  const mask = (s) => secrets.reduce((t, v) => t.split(v).join('<attempt>'), s);

  const store = {
    dir,
    fresh,
    state,
    mask,
    record: (entry) => appendFileSync(at('record.jsonl'), `${mask(JSON.stringify({ t: new Date().toISOString(), ...entry }))}\n`),
    save() { replace(at('state.json'), state); },
    /** changes.json and guest-asks.json are rebuilt from the state, so a row exists once per event whatever restarts. */
    writeOutputs() {
      const all = Object.entries(state.events);
      replace(at('changes.json'), all.filter(([, r]) => r.change).map(([id, r]) => ({ attempt: tag, booking: r.booking, ...r.change, event: id, at: r.decidedAt })));
      // Every guest message with what it asked: which of them the payout may pay is the formula's call.
      replace(at('guest-asks.json'), all.filter(([, r]) => r.type === 'guest.message').map(([id, r]) => ({ attempt: tag, booking: r.booking, event: id, kind: r.guestKind ?? 'undecided' })));
      // Events whose booking the payout may have to leave to the owner. `must`: the course does not have what the
      // desk recorded (or sent two contents under one id), so the booking waits whatever the formula says.
      replace(at('doubts.json'), all
        .filter(([, r]) => r.mismatch || r.unstored || r.changedContent || (r.type !== 'guest.message' && r.result && (r.result !== 'applied' || r.failure)))
        .map(([id, r]) => ({ attempt: tag, booking: r.booking, event: id, result: [r.result, r.failure, r.mismatch, r.unstored].filter(Boolean).join(', '), must: Boolean(r.mismatch || r.unstored || r.changedContent) })));
    },
    writeSummary(complete, how) {
      const records = Object.values(state.events);
      const count = (f) => records.filter(f).length;
      replace(at('summary.json'), {
        attempt: tag, complete, how, job: state.job, opensAt: state.opensAt, closesAt: state.closesAt,
        events: records.length,
        stored: count((r) => Object.values(r.deliveries).some((d) => d.stored) && Object.values(r.deliveries).every((d) => d.stored || d.ackOnly)),
        applied: count((r) => r.result === 'applied'),
        conflict: count((r) => r.result === 'conflict'),
        parked: count((r) => r.result === 'parked'),
        changes: count((r) => r.change),
        waitsForOwner: Object.entries(state.events).filter(([, r]) => r.result !== 'applied' || r.failure || r.mismatch || r.unstored).map(([id, r]) => ({ event: id, booking: r.booking, result: r.result, why: r.why, failure: r.failure, mismatch: r.mismatch, unstored: r.unstored })),
      });
    },
    has: (name) => existsSync(at(name)),
    file: at,
  };
  if (fresh) {
    store.save();
    store.writeOutputs();
  }
  return store;
}
