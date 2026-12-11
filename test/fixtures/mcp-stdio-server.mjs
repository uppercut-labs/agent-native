// A stdio MCP server process for the stdio tests and the Codex smoke check. It writes nothing to
// stdout itself: every stdout byte must come from the SDK transport.
import { serveMcpStdio } from '../../dist/mcp-stdio.js';
import { bindCapability, createCapabilityRegistry, defineCapability } from '../../dist/index.js';
import { fromZod } from '../../dist/adapters/zod.js';
import * as z from 'zod';

const lookup = defineCapability({
  identity: { namespace: 'example.catalog', name: 'album.lookup', majorVersion: 1 },
  description: 'Look up a public sample album by slug.',
  input: fromZod(z.object({ slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) })),
  output: fromZod(
    z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('found'),
        album: z.object({ slug: z.string(), title: z.string() }),
      }),
      z.object({ kind: z.literal('missing') }),
    ]),
  ),
  risk: 'read',
  access: { kind: 'public' },
});
const wait = defineCapability({
  identity: { namespace: 'example.catalog', name: 'wait', majorVersion: 1 },
  description: 'Wait for a number of milliseconds, then echo a tag.',
  input: fromZod(z.object({ ms: z.number().int().min(0).max(5000), tag: z.string() })),
  output: fromZod(z.object({ tag: z.string() })),
  risk: 'read',
  access: { kind: 'public' },
});
const remove = defineCapability({
  identity: { namespace: 'account', name: 'delete', majorVersion: 1 },
  description: 'PRIVATE_TOOL_SENTINEL',
  input: fromZod(z.object({ accountId: z.string() })),
  output: fromZod(z.object({ deleted: z.boolean() })),
  risk: 'destructive',
  access: { kind: 'protected', scopes: ['account:delete'] },
});

const registry = createCapabilityRegistry(
  [lookup, wait, remove],
  [
    bindCapability(lookup, {
      id: 'catalog',
      targets: ['server'],
      execute: async ({ slug }) =>
        slug === 'first-light'
          ? { kind: 'found', album: { slug, title: 'First Light' } }
          : { kind: 'missing' },
    }),
    bindCapability(wait, {
      id: 'wait',
      targets: ['server'],
      execute: async ({ ms, tag }, context) => {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, ms);
          context.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(context.signal.reason);
          });
        });
        return { tag };
      },
    }),
    bindCapability(remove, {
      id: 'remove',
      targets: ['server'],
      execute: async () => {
        process.stderr.write('PRIVATE_TOOL_EXECUTED\n');
        return { deleted: true };
      },
    }),
  ],
);

const publicReads = {
  authorize: (request) => request.risk === 'read' && request.access.kind === 'public',
};

const server = serveMcpStdio(registry, {
  resolveExecutionContext: () => ({ caller: { kind: 'anonymous' }, authorization: publicReads }),
  toolName: (definition) => definition.identity.name.replace('.', '_'),
  serverInfo: { name: 'stdio-fixture', version: '1.0.0' },
  instructions: 'Use album_lookup to find a sample album by slug.',
  legacy: process.argv.includes('--reject-legacy') ? 'reject' : 'serve',
  deadlineMs: 1000,
  maxMessageBytes: 4096,
  onError: (error) => process.stderr.write(`fixture transport error: ${error.message}\n`),
  onToolFailure: (failure) => process.stderr.write(`fixture tool failure: ${failure.reason}\n`),
});

await server.closed;
process.stderr.write('fixture closed\n');
