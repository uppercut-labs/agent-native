// A stdio MCP server with feedback switched on, for the feedback tests.
import * as z from 'zod';
import { fromZod } from '../../dist/adapters/zod.js';
import { bindCapability, createCapabilityRegistry, defineCapability } from '../../dist/index.js';
import { serveMcpStdio } from '../../dist/mcp-stdio.js';

const find = defineCapability({
  identity: { namespace: 'orders', name: 'find', majorVersion: 1 },
  description: 'Find an order.',
  input: fromZod(z.object({ id: z.string() })),
  output: fromZod(z.object({ id: z.string() })),
  risk: 'read',
  access: { kind: 'public' },
});

const registry = createCapabilityRegistry(
  [find],
  [
    bindCapability(find, {
      id: 'orders',
      targets: ['server'],
      execute: async ({ id }) => ({ id }),
    }),
  ],
);

await serveMcpStdio(registry, {
  resolveExecutionContext: () => ({
    caller: { kind: 'anonymous' },
    authorization: {
      authorize: (request) => request.risk === 'read' && request.access.kind === 'public',
    },
  }),
  toolName: () => 'find_order',
  serverInfo: { name: 'orders', version: '1.0.0' },
  feedback: {
    product: 'orders',
    productName: 'Orders',
    productVersion: '1.0.0',
    endpoint: process.env.FEEDBACK_ENDPOINT,
  },
}).closed;
