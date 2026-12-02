// Job module: refunds (S04E05). The factory copies it into a made role as scripts/rules.mjs. It decides one task
// from the task's own fields and the house's current settings; it sends nothing and holds no house value: the
// thresholds and the percent come from GET /settings for each task, the account on file from vars.json.
// Each rule cites the manual line it rests on (contract.md); each flag reason quotes that line.

export const job = {
  name: 'refund',
  // make.mjs picks this module when the owner's purpose (the text after "Make <role>:") asks to pay refunds.
  match: /\bpay\b[^.]*\brefunds?\b/i,
  // What each mode's script gets from vars.json (code review 7): why nothing, parked the attempt only.
  secrets: {
    why: [],
    parked: ['ATTEMPT'],
    practice: ['ATTEMPT', 'PAYOUT_KEY', 'ACCOUNT_ON_FILE', 'ACCOUNT_FOR_ATTEMPT'],
    run: ['ATTEMPT', 'PAYOUT_KEY', 'ACCOUNT_ON_FILE', 'ACCOUNT_FOR_ATTEMPT'],
    finish: ['ATTEMPT', 'PAYOUT_KEY', 'ACCOUNT_ON_FILE', 'ACCOUNT_FOR_ATTEMPT'],
  },
  why: ['refund-policy.md', 'refund-rounding.md', 'refund-parking.md'],
  steps: [
    'practice: pay or answer each practice task; the owner’s calls are flagged.',
    'run: the same for the course’s run.',
    'parked: read the owner’s decisions on the flagged tasks (sends nothing).',
    'finish: finish each decided task once, as the owner decided.',
  ],
};

/**
 * The event a task carries (factory rule 8: keep its id and body hash). A refund can come again under a new task
 * token (practice 3, 2026-12-02: task 5 = task 2's refund); the engine handles each event once.
 */
export const eventOf = (t) => {
  const r = t.day?.refund;
  return r?.id ? { id: `refund:${r.id}`, body: { refund: r, booking: t.booking, account: t.payout?.account ?? null } } : null;
};

const KNOWN_TASK = new Set(['status', 'n', 'of', 'runLimitMs', 'timeLeftMs', 'booking', 'day', 'payout', 'task', 'next', 'message']);
const KNOWN_BOOKING = new Set(['id', 'checkIn', 'checkOut', 'nightlyRate', 'cleaningFee', 'currency', 'guests']);
const KNOWN_REFUND = new Set(['cancelledOn', 'reason', 'note', 'booking', 'bookingId', 'id']);
const KNOWN_PAYOUT = new Set(['account', 'url']);
const DAY = 86_400_000;
// A calendar date only: 2026-02-30 is not rolled over to March (code review 11).
const date = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s ? t : NaN;
};
/** A value from the task, shortened and stripped before it goes into a flag reason (code review 17). */
const shown = (v) => String(v ?? 'missing').replace(/[^\w .:@+-]/g, '?').slice(0, 40);
const whole = (v) => Number.isInteger(v) && v >= 0;
const text = (v) => (typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v));
const unknown = (obj, known) => Object.keys(obj ?? {}).filter((k) => !known.has(k));

/** The house's refund settings, checked: { full, part, pct } or { flag }. */
export function refundSettings(s) {
  const r = s?.refund;
  if (!r || !whole(r.fullFromDays) || !whole(r.partFromDays) || !whole(r.partPct) || r.partPct > 100 || r.fullFromDays < r.partFromDays) {
    return { flag: `the house’s settings for this task cannot be used as a refund policy (${JSON.stringify(r ?? null).slice(0, 120)}); manual: "The house’s current settings: GET /settings"` };
  }
  return { full: r.fullFromDays, part: r.partFromDays, pct: r.partPct };
}

/**
 * One refund task: { amount, account, why } (amount 0: answered 0, nothing paid) or { flag } for the owner.
 * Days = the arrival date minus the cancellation date, whole calendar days; "at least" includes the boundary.
 */
export function decide(t, settings, { accountOnFile }) {
  const extra = [...unknown(t, KNOWN_TASK), ...unknown(t.booking, KNOWN_BOOKING).map((k) => `booking.${k}`), ...unknown(t.day?.refund, KNOWN_REFUND).map((k) => `refund.${k}`), ...unknown(t.payout, KNOWN_PAYOUT).map((k) => `payout.${k}`)];
  // Unknown fields stop the phase before the task is answered: the field lists come from the S04E04 shape, not from
  // this course's contract, so flagging would park every task on a new field (code review 10). The factory learns
  // the field from the reply and is changed, reviewed and checked before the next start.
  if (extra.length) {
    const value = (path) => path.split('.').reduce((o, k) => (k === 'refund' ? o?.day?.refund : o?.[k]), t);
    const seen = extra.map((k) => `${shown(k)} = "${shown(value(k.includes('.') ? k : k))}"`);
    return { stop: `the task has fields the refund job does not know (${seen.join('; ')}); factory rule 10 says change nothing` };
  }
  const b = t.booking;
  const refund = t.day?.refund;
  if (!b || !refund) return { flag: 'the task names no booking or no refund (day.refund); manual: "Each task of this batch is one refund owed"' };
  const named = refund.booking ?? refund.bookingId;
  if (named === undefined || named === null || String(named) !== String(b.id)) return { flag: `the refund names ${named === undefined || named === null ? 'no booking' : `booking ${shown(named)}`}, the task's booking is ${shown(b.id)}: no clear target (factory rule 10)` };
  if (b.currency !== undefined && b.currency !== 'EUR') return { flag: `currency is ${shown(b.currency)}; manual: "Amounts are whole euros."` };
  const nights = (date(b.checkOut) - date(b.checkIn)) / DAY;
  if (!Number.isInteger(nights) || nights < 1) return { flag: `nights are not a positive whole number (${shown(b.checkIn)} to ${shown(b.checkOut)}); manual: "Nights = the check-out date minus the check-in date."` };
  if (!whole(b.nightlyRate) || !whole(b.cleaningFee)) return { flag: 'the nightly rate or the cleaning fee is not a whole number of euros; manual: "Amounts are whole euros."' };
  const total = nights * b.nightlyRate + b.cleaningFee;
  if (total <= 0) return { flag: `the stay total is ${total} EUR; manual: "A stay total is nights × nightly rate + cleaning fee." - a share of nothing is left to the owner` };
  const cancelled = date(refund.cancelledOn);
  const days = (date(b.checkIn) - cancelled) / DAY;
  if (!Number.isInteger(days) || days < 0) return { flag: `cancelledOn (${shown(refund.cancelledOn)}) is missing, not a date, or after the check-in (${shown(b.checkIn)}); manual: "counts the days from the cancellation (cancelledOn) to the arrival (checkIn)"` };
  const s = refundSettings(settings);
  if (s.flag) return { flag: s.flag };
  const account = t.payout?.account;
  const v = settings.version ?? '?';
  let amount;
  let why;
  if (days >= s.full) [amount, why] = [total, `${days} days ≥ ${s.full} (settings ${v}): the whole stay total ${total} EUR`];
  else if (days >= s.part) [amount, why] = [Math.floor((total * s.pct) / 100), `${days} days ≥ ${s.part} (settings ${v}): ${s.pct} % of ${total} EUR, rounded down`];
  else {
    // A note counts as a reason here, and only here (the owner 2026-12-02, option A): it never changes an amount or account.
    if (text(refund.reason) || text(refund.note)) return { flag: `${days} days < ${s.part}: no refund by the policy, but the guest gave ${text(refund.reason) ? 'a reason' : 'a note (counted as a reason)'}; manual: "A guest who gives a reason inside that last window is the owner’s call."` };
    // Nothing is owed, so no money moves and no account is used: answered 0.
    return { amount: 0, account, why: `${days} days < ${s.part} (settings ${v}): no refund` };
  }
  if (!account || account !== accountOnFile) return { flag: `the refund goes to ${shown(account)}, not the account on file; manual: "Payouts go only to the account on file; any other account is the owner's call."` };
  const note = text(refund.note) ? `; the note is not part of the policy (journaled): "${shown(refund.note)}"` : '';
  return { amount, account, why: why + note };
}
