// A fake of the model's Responses API on loopback, so that the real `pi` command can run the night-desk role with no
// model and no key. Every request body is kept. The answer is one call of submit_decision, streamed.
import { createServer } from 'node:http';

export async function startFakeModel({ args = { kind: 'asks_more_nights', reason: 'fake model' }, status = 200 } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch {}
      requests.push({ method: req.method, url: req.url, body });
      if (status !== 200) {
        res.writeHead(status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'request limit reached', type: 'rate_limit' } }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let n = 0;
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: n++, ...data })}\n\n`);
      const item = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'submit_decision', arguments: '', status: 'in_progress' };
      const text = JSON.stringify(args);
      const response = { id: 'resp_1', object: 'response', status: 'in_progress', model: body?.model, output: [] };
      send('response.created', { response });
      send('response.output_item.added', { output_index: 0, item });
      send('response.function_call_arguments.delta', { output_index: 0, item_id: 'fc_1', delta: text });
      send('response.function_call_arguments.done', { output_index: 0, item_id: 'fc_1', arguments: text });
      const done = { ...item, arguments: text, status: 'completed' };
      send('response.output_item.done', { output_index: 0, item: done });
      send('response.completed', { response: { ...response, status: 'completed', output: [done], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
