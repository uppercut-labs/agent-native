import assert from 'node:assert/strict';
import { createCursorHarnessAdapter } from '@uppercut-labs/agent-native/harness/cursor';

// The optional @cursor/sdk peer is deliberately absent from this consumer.
const adapter = createCursorHarnessAdapter({
  apiKey: 'cursor_packed_consumer_placeholder',
  model: 'fixture-model',
  local: {},
});
assert.deepEqual((await adapter.describe()).targets, ['local']);
await assert.rejects(
  adapter.openSession({ target: 'local', workspace: process.cwd() }),
  (error) => error.reason === 'provider-unavailable' && /Install @cursor\/sdk/.test(error.message),
);
console.log('Packed Cursor export and missing-SDK guidance passed; no inference requested.');
