// vars: reads the secrets from vars.json at the top of the desk (one file for every role). The model never sees a
// value: the code tool passes only the names a mode needs to its script (see code.mjs).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DESK = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** name -> value from vars.json; a missing or broken file gives no vars. */
export function loadVars() {
  try {
    const raw = JSON.parse(readFileSync(join(DESK, 'vars.json'), 'utf8'));
    return Object.fromEntries(Object.entries(raw).filter(([k, v]) => /^[A-Z][A-Z0-9_]*$/.test(k) && typeof v === 'string'));
  } catch {
    return {};
  }
}
