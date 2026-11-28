// The night-desk model's only tool. It takes a closed answer, writes it to the file the poller named (once), and
// ends the run. It cannot read, send or change anything else.
import { writeFileSync } from 'node:fs';
import { GUEST_KINDS, guestAnswer } from '../lib/rules.mjs';

export default function (pi) {
  pi.registerTool({
    name: 'submit_decision',
    label: 'submit_decision',
    description: 'Saves your one decision about the guest message. Call it exactly once; it ends your work.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'reason'],
      properties: {
        kind: { type: 'string', enum: GUEST_KINDS, description: 'What the guest message asks.' },
        reason: { type: 'string', description: 'One short sentence: why this kind.' },
      },
    },
    async execute(_id, p) {
      const text = JSON.stringify({ kind: p.kind, reason: String(p.reason ?? '') });
      const say = (t, failed) => ({ content: [{ type: 'text', text: t }], details: { failed }, terminate: !failed });
      if (!guestAnswer(text)) return say('Not saved: kind must be one of the listed values.', true);
      try {
        writeFileSync(process.env.NIGHT_RESULT, text, { flag: 'wx' });
      } catch {
        return say('Not saved: a decision was saved already, or there is no event.', false);
      }
      return say('Saved.', false);
    },
  });
}
