// The local server. The caller is the person who runs the process, named by NOTES_USER.
// Only protocol messages go to stdout; everything else goes to stderr.
import { serveMcpStdio } from '@uppercut-labs/agent-native/mcp/stdio';
import { createNotesRegistry, READ_SCOPE, sharedOptions, WRITE_SCOPE } from './notes.mjs';

const user = process.env.NOTES_USER;
if (!user) {
  process.stderr.write('notes: set NOTES_USER to the person this process acts for.\n');
  process.exit(2);
}

const person = { kind: 'authenticated', subject: user, scopes: [READ_SCOPE, WRITE_SCOPE] };

await serveMcpStdio(createNotesRegistry(), {
  ...sharedOptions,
  // These notes belong to the person at this computer, so every tool is theirs to use.
  resolveExecutionContext: () => ({ caller: person, authorization: { authorize: () => true } }),
  discoverProtected: () => true,
  onError: (error) => process.stderr.write(`notes: ${error.message}\n`),
}).closed;
