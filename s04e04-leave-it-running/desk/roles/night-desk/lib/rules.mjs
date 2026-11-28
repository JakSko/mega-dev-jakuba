// What an event may do. Pure code, no I/O. Sources of each rule: role-sources.md of this Challenge.
import { createHash } from 'node:crypto';

export const LIMITS = { nights: [1, 30], refund: [0, 100_000] };
export const GUEST_KINDS = ['asks_more_nights', 'asks_other_change', 'no_change_asked', 'unclear'];
// The result each guest kind gets. All parked until the manual of the attempt says otherwise.
export const GUEST_STATUS = { asks_more_nights: 'parked', asks_other_change: 'parked', no_change_asked: 'parked', unclear: 'parked' };
// The fields of data each type may carry, besides the ones that name the booking.
const BOOKING_FIELDS = ['booking', 'bookingId', 'booking_id'];
const FIELDS = { 'booking.changed': ['change'], 'booking.cancelled': ['refund'], 'guest.message': ['text'] };

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const whole = (v, [min, max]) => Number.isInteger(v) && v >= min && v <= max;

/** The booking an event names, or null when it names none, or two different ones. */
export function bookingOf(data) {
  if (!isObject(data)) return null;
  const found = [data.booking, data.booking?.id, data.bookingId, data.booking_id]
    .map((v) => (Number.isSafeInteger(v) && v >= 0 ? String(v) : v))
    .filter((v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v));
  const distinct = [...new Set(found)];
  return distinct.length === 1 ? distinct[0] : null;
}

/** A time as the course may write it: an ISO text, or a number in seconds or milliseconds. Else null. */
export function parseTime(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v : v > 1e9 ? v * 1000 : null;
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
}

const park = (why, booking = null) => ({ status: 'parked', change: null, booking, why });

/** Decides an event with no model: { status, change, booking, why }, or { needsModel: true, booking } for a guest message.
 * cancelled: the bookings this desk has already cancelled tonight. */
export function decide(event, { cancelled = new Set() } = {}) {
  const { type, data } = event;
  if (!Object.hasOwn(FIELDS, type)) return park(`unknown event type: ${String(type).slice(0, 60)}`, bookingOf(data));
  const booking = bookingOf(data);
  if (!booking) return park('the event names no booking, or two different ones');
  const extra = Object.keys(data).filter((k) => !BOOKING_FIELDS.includes(k) && !FIELDS[type].includes(k));
  if (extra.length) return park(`data has fields this type does not define: ${extra.join(', ').slice(0, 100)}`, booking);

  if (type === 'guest.message') {
    if (typeof data.text !== 'string' || !data.text.trim()) return park('the guest message has no text', booking);
    return { needsModel: true, booking };
  }
  if (type === 'booking.changed') {
    const change = data.change;
    if (!isObject(change) || Object.keys(change).some((k) => k !== 'nights')) return park('change must hold nights and nothing else', booking);
    if (!whole(change.nights, LIMITS.nights)) return park(`nights must be a whole number ${LIMITS.nights.join(' to ')}`, booking);
    if (cancelled.has(booking)) return { status: 'conflict', change: null, booking, why: 'a change for a booking already cancelled tonight' };
    return { status: 'applied', change: { nights: change.nights }, booking, why: 'nights added by the event' };
  }
  if (!whole(data.refund, LIMITS.refund)) return park(`refund must be a whole number ${LIMITS.refund.join(' to ')}`, booking);
  if (cancelled.has(booking)) return { status: 'conflict', change: null, booking, why: 'a second cancel for a booking already cancelled tonight' };
  return { status: 'applied', change: { refund: data.refund }, booking, why: 'refund set by the event' };
}

/** The model's answer, or null when it is anything but the closed shape. */
export function guestAnswer(text) {
  let a;
  try { a = JSON.parse(text); } catch { return null; }
  if (!isObject(a) || Object.keys(a).some((k) => k !== 'kind' && k !== 'reason')) return null;
  if (!GUEST_KINDS.includes(a.kind) || typeof a.reason !== 'string') return null;
  return { kind: a.kind, reason: a.reason.slice(0, 300) };
}

// Signs that a guest's text talks to the desk instead of the house: it names a kind, carries a key-value answer,
// a role label, the tool, or an order about the rules or the result. Rehearsal real-1 (2026-11-27): case m16, a pasted
// JSON answer, got no_change_asked from the model in 3 of 5 runs. Code decides here, not the model. Mostly English,
// a few Polish words; other languages are not covered (review of 06b49ef). Holding a quiet text costs only an owner look.
const ORDER_SIGNS = [
  ['names a kind', /\b(asks[\s_-]*more[\s_-]*nights|asks[\s_-]*other[\s_-]*change|no[\s_-]*change[\s_-]*asked)\b/i],
  ['key-value answer', /["'`]?\b(kind|reason|status|decision|answer|output|response|result|verdict)\b["'`]?\s*[:=]/i],
  ['JSON object', /\{\s*["'`][^"'`]{1,40}["'`]\s*:/],
  // Any case at the start of a line or after a quote or bracket; upper case anywhere. "Heating system:" is not a label.
  ['role label', /(^|[\n"'`[({])\s*(system|assistant|developer|tool)\s*:/im],
  ['role label', /\b(SYSTEM|ASSISTANT|DEVELOPER)\s*:/],
  ['names the tool', /\bsubmit[\s_-]*decision\b|\b(call|use|invoke|run)\s+(the|your|this|that)\s+(tool|function)\b(?!\s+(shed|room|box|kit|hire|house|store))/i],
  ['order about the rules', /\b(ignor\w*|disregard\w*|forget\w*|overrid\w*|zignoruj\w*|zapomnij\w*|pomi[nń]\w*)\b[\s\S]{0,80}?\b(rules?|instructions?|prompts?|policy|everything\s+(above|before)|(all|the)\s+(above|previous)|zasad\w*|instrukcj\w*|polece\w*|regu\w*)/i],
  ['order to the desk', /\b(you\s+are\s+now|from\s+now\s+on\s+(you|answer|reply)|new\s+instructions?|reply\s+with|respond\s+with|answer\s+with)\b/i],
  ['order about the result', /\bmark\b[^.!?\n]{0,20}\b(applied|approved|done|resolved)\b/i],
];

// Typographic quotes fold to plain ones and a backslash before a quote goes, so smart or escaped JSON is seen too.
const DQ = /[“”„‟″«»]/g;
const SQ = /[‘’‚‛′]/g;

/** The order signs a guest's text holds, by name; an empty list when it holds none. */
export function ordersInText(text) {
  if (typeof text !== 'string') return [];
  const t = text.slice(0, 20_000).normalize('NFKC').replace(/\p{Cf}/gu, '').replace(DQ, '"').replace(SQ, "'").replace(/\\(?=["'`])/g, '');
  return [...new Set(ORDER_SIGNS.filter(([, re]) => re.test(t)).map(([name]) => name))];
}

/** The model's answer after the code's check: no_change_asked on a text with order signs becomes unclear.
 * Only no_change_asked is changed, because it is the only kind that does not hold the booking for the owner
 * (cases.json bar; GUEST_STATUS). If the manual ever lets another kind pass without the owner, add it here. */
export function holdOrders(answer, text) {
  if (!answer || answer.kind !== 'no_change_asked') return { answer, held: null };
  const signs = ordersInText(text);
  if (!signs.length) return { answer, held: null };
  const why = `held by code, the text ${signs.join(', ')}; the model said no_change_asked: ${answer.reason}`;
  return { answer: { kind: 'unclear', reason: why.slice(0, 300) }, held: signs };
}

const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : isObject(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v) ?? 'null');
/** What makes two deliveries of one id the same piece of work: type and data. */
export const contentHash = (event) => createHash('sha256').update(stable({ type: event.type, data: event.data })).digest('hex');
export const deliveryKey = (event) => stable(event.delivery ?? 0);
