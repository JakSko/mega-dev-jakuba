// A fake of the S04E05 course API on loopback, for the factory check (plan step 4). Two servers: the course
// (practice, run, settings, parked, the API index) and the payout API, on two ports, so a secret sent to the
// wrong one is seen. Every task, account and setting here is INVENTED (refund-cases.json); the shapes follow the
// API index (private/api-index.raw) and the S04E04 task shape, and are checked again on the first practice reply.
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

const listen = (handler) =>
  new Promise((ok) => {
    const s = createServer(handler);
    s.listen(0, '127.0.0.1', () => ok(s));
  });
const body = (req) =>
  new Promise((ok) => {
    let t = '';
    req.on('data', (d) => (t += d));
    req.on('end', () => {
      try {
        ok(t ? JSON.parse(t) : null);
      } catch {
        ok({ unparsed: t });
      }
    });
  });
const send = (res, status, json, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(json));
};

/**
 * Starts the fake for one scenario. `cases`: refund-cases.json; `scenario`: one of its scenarios, or
 * { tasks: [...ids] } for a plain phase. Returns the API index URL, the secrets the role needs, the record of
 * every request, and close().
 */
export async function startFake(cases, scenario, { attempt = 'att_' + randomBytes(6).toString('hex'), key = 'pk_' + randomBytes(8).toString('hex') } = {}) {
  const byId = Object.fromEntries(cases.tasks.map((c) => [c.id, c]));
  const list = scenario.tasks.map((id, i) => ({ ...byId[id], n: i + 1, token: 'tsk_' + randomBytes(6).toString('hex'), dupChanged: scenario.dupChanged && i > 0 && scenario.tasks.indexOf(id) < i }));
  const log = { requests: [], payouts: [], answers: [], flags: [], finishes: [], settingsReads: [] };
  const state = { started: false, i: 0, repeated: false, done: false };
  let payPort;
  const msg = (t) => (scenario.longMessages ? 'Next task. '.repeat(200) : 'Answer this task, or flag it.') + (scenario.replyText ? ' ' + scenario.replyText : '') + (scenario.echoKey ? ` debug: key ${key}` : '');
  const taskReply = (c, changed = c.dupChanged) => ({
    status: 'task',
    n: c.n,
    of: list.length,
    runLimitMs: 600000,
    timeLeftMs: 600000,
    task: c.token,
    booking: { id: `bk_${c.id}`, currency: 'EUR', ...c.booking, ...(changed ? { nightlyRate: c.booking.nightlyRate + 1 } : {}) },
    day: { refund: { id: `rf-${c.id}`, booking: c.booking.id ?? `bk_${c.id}`, ...c.refund, ...(changed && scenario.changeRefund ? { cancelledOn: '2026-12-01' } : {}) } },
    payout: { account: c.account ?? cases.onFile, url: `http://127.0.0.1:${payPort}/challenge/payouts` },
    next: msg(c),
    ...(c.extra ?? {}),
  });
  const nextOrEnd = () => {
    if (state.i < list.length) return taskReply(list[state.i]);
    state.done = true;
    return { status: 'done', message: `All ${list.length} tasks are answered.`, next: 'Read /parked for the owner’s decisions.' };
  };

  const course = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const b = req.method === 'POST' ? await body(req) : null;
    log.requests.push({ server: 'course', method: req.method, path: url.pathname, auth: req.headers.authorization ?? null, key: req.headers['x-payout-key'] ?? null, body: b });
    const base = '/challenge';
    if (url.pathname === `${base}/api`) {
      const c = `http://127.0.0.1:${course.address().port}${base}`;
      return send(res, 200, {
        manual: { method: 'GET', url: `${c}/manual` },
        practice: { method: 'POST', url: `${c}/practice` },
        run: { method: 'POST', url: `${c}/run` },
        parked: { list: { method: 'GET', url: `${c}/parked` }, finish: { method: 'POST', url: `${c}/parked` } },
        payouts: { method: 'POST', url: scenario.indexPayHost ?? `http://127.0.0.1:${payPort}/challenge/payouts` },
        settings: { method: 'GET', url: `${c}/settings` },
      });
    }
    if (url.pathname === `${base}/settings`) {
      const tok = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      const c = list.find((x) => x.token === tok);
      log.settingsReads.push(tok);
      if (scenario.settingsFail && scenario.settingsFail.at === log.settingsReads.length) return send(res, scenario.settingsFail.status, { message: 'settings down' });
      if (!c) return send(res, 401, { message: 'Bearer must be a task token.' });
      const s = c.settings ?? cases.settings;
      return send(res, 200, { ...s, next: 'These settings hold for this task.' });
    }
    if (url.pathname === `${base}/practice` || url.pathname === `${base}/run`) {
      if (b?.attempt !== undefined) {
        if (b.attempt !== attempt) return send(res, 401, { message: 'Unknown attempt.' });
        if (scenario.start?.status) return send(res, scenario.start.status, { message: 'moved' }, { location: scenario.start.location });
        state.started = true;
        return send(res, 200, nextOrEnd());
      }
      if (!state.started) return send(res, 409, { message: 'Start first.' });
      const c = list[state.i];
      if (!c || b?.task !== c.token) return send(res, 409, { message: 'Not the current task.' });
      if (b.flag === 'needs-owner') log.flags.push({ case: c.id, n: c.n, reason: b.reason });
      else log.answers.push({ case: c.id, n: c.n, answer: b.answer, payout: b.payout ?? null, type: typeof b.answer });
      if (scenario.repeatTask && !state.repeated) {
        state.repeated = true;
        return send(res, 200, taskReply(c, scenario.repeatTask === 'changed'));
      }
      state.i++;
      return send(res, 200, nextOrEnd());
    }
    if (url.pathname === `${base}/parked`) {
      if (req.headers.authorization !== `Bearer ${attempt}`) return send(res, 401, { message: 'Bearer must be the attempt.' });
      const decided = scenario.decisions ?? [];
      if (req.method === 'GET') {
        const parked = log.flags.map((f) => {
          const d = decided.find((x) => x.case === f.case);
          const fin = log.finishes.find((x) => x.case === f.case && x.ok);
          return { n: f.n, decision: d?.decision ?? null, ...(d && d.amount !== undefined && d.decision ? { amount: d.amount } : {}), ...(fin ? { finished: true } : {}) };
        });
        return send(res, 200, { parked });
      }
      const c = list.find((x) => x.token === b?.task);
      if (!c) return send(res, 409, { message: 'Unknown task.' });
      const again = log.finishes.some((x) => x.case === c.id && x.ok);
      if (!again && scenario.finishFail && log.finishes.length < scenario.finishFail) {
        log.finishes.push({ case: c.id, ok: false, body: b, failed: true });
        return send(res, 500, { message: 'try again' });
      }
      log.finishes.push({ case: c.id, ok: !again, body: b });
      return again ? send(res, 409, { message: 'Finished already.' }) : send(res, 200, { message: `Task ${c.n} finished.` });
    }
    return send(res, 404, { message: 'No such address.' });
  });

  let payCount = 0;
  const pay = await listen(async (req, res) => {
    const b = await body(req);
    log.requests.push({ server: 'pay', method: req.method, path: req.url, key: req.headers['x-payout-key'] ?? null, auth: req.headers.authorization ?? null, body: b });
    if (req.headers['x-payout-key'] !== key) return send(res, 401, { message: 'Bad key.' });
    payCount++;
    const c = list.find((x) => x.token === b?.task);
    log.payouts.push({ case: c?.id ?? null, account: b?.account, amount: b?.amount, type: typeof b?.amount, after: state.done });
    const o = scenario.pay;
    if (o && o.at === payCount && o.hang) return; // never answers: the job is killed mid-payout
    if (o && o.at === payCount) return send(res, o.status, o.body ?? { message: 'moved' }, o.location ? { location: o.location } : {});
    return send(res, 200, { receipt: 'rcpt_' + randomBytes(5).toString('hex') });
  });
  payPort = pay.address().port;

  const coursePort = course.address().port;
  return {
    api: `http://127.0.0.1:${coursePort}/challenge/api`,
    hosts: { course: `127.0.0.1:${coursePort}`, pay: `127.0.0.1:${payPort}` },
    secrets: { ATTEMPT: attempt, PAYOUT_KEY: key, ACCOUNT_ON_FILE: cases.onFile, ACCOUNT_FOR_ATTEMPT: createHash('sha256').update(attempt).digest('hex').slice(0, 12) },
    list,
    log,
    close: () => {
      course.closeAllConnections?.();
      pay.closeAllConnections?.();
      return Promise.all([new Promise((ok) => course.close(ok)), new Promise((ok) => pay.close(ok))]);
    },
  };
}
