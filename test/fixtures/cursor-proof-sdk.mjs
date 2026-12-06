// Offline stand-in for `@cursor/sdk` used to exercise scripts/check-cursor-harness.mjs
// without a network call, an API key or a Cursor account.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createFakeCursorSdk } from './cursor-sdk-fake.mjs';

const CREATE = 'Create proof.txt containing exactly: ';
const REPLACE = 'Replace world with ';

export const sdk = createFakeCursorSdk({
  async onPrompt({ cwd, prompt }) {
    const file = path.join(cwd, 'proof.txt');
    if (prompt.startsWith(CREATE)) {
      await writeFile(file, `${prompt.slice(CREATE.length)}\n`);
    } else if (prompt.startsWith(REPLACE)) {
      const replacement = prompt.slice(REPLACE.length).replace(/\.$/, '');
      await writeFile(file, (await readFile(file, 'utf8')).replace('world', replacement));
    }
  },
}).sdk;
