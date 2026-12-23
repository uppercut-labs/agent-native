import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import * as z from 'zod';
import { fromZod } from '../dist/adapters/zod.js';
import {
  bindCapability,
  CapabilityError,
  createCapabilityRegistry,
  defineCapability,
} from '../dist/index.js';
import { createMcpHandler } from '../dist/mcp.js';
import { serveMcpStdio } from '../dist/mcp-stdio.js';

const fixturePath = fileURLToPath(new URL('./fixtures/mcp-stdio-server.mjs', import.meta.url));
const codexOpeningPath = new URL('./fixtures/codex-0.175-stdio-opening.jsonl', import.meta.url);
const MODERN = '2026-07-28';

function envelope(version = MODERN) {
  return {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientInfo': { name: 'stdio-test', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
}

function modern(id, method, params = {}) {
  return { jsonrpc: '2.0', id, method, params: { ...params, _meta: envelope() } };
}

function legacyInitialize(id = 1) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'stdio-test', version: '1.0.0' },
    },
  };
}

// Runs the fixture as a child process, the way an MCP client starts a stdio server.
function startFixture(args = []) {
  const child = spawn(process.execPath, [fixturePath, ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const raw = [];
  const lines = [];
  const waiters = [];
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    let index = stdout.indexOf('\n');
    while (index !== -1) {
      const line = stdout.slice(0, index);
      stdout = stdout.slice(index + 1);
      raw.push(line);
      lines.push(JSON.parse(line));
      for (const waiter of [...waiters]) waiter();
      index = stdout.indexOf('\n');
    }
  });
  const exited = once(child, 'exit');
  return {
    raw,
    send(message) {
      child.stdin.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
    },
    async read(count, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs;
      while (lines.length < count) {
        if (Date.now() > deadline) {
          throw new Error(`expected ${count} messages, got ${lines.length}; stderr: ${stderr}`);
        }
        await new Promise((resolve) => {
          const waiter = () => {
            waiters.splice(waiters.indexOf(waiter), 1);
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(waiter, 50);
          waiters.push(waiter);
        });
      }
      return lines.splice(0, count);
    },
    stderr: () => stderr,
    async end() {
      child.stdin.end();
      const [code] = await exited;
      return { code, unread: lines, trailing: stdout };
    },
    exited,
  };
}

function assertJsonRpcOnly(raw) {
  for (const line of raw) {
    const message = JSON.parse(line);
    assert.equal(message.jsonrpc, '2.0', `stdout carried a non-JSON-RPC line: ${line}`);
  }
}

test('stdio serves the frames Codex 0.175 opens with: server/discover in a 2026-07-28 envelope', async () => {
  const frames = (await readFile(codexOpeningPath, 'utf8')).trim().split('\n');
  assert.equal(JSON.parse(frames[0]).method, 'server/discover');
  const fixture = startFixture();
  for (const frame of frames) fixture.send(frame);
  const [discover, list, call] = await fixture.read(3);

  assert.equal(discover.id, 0);
  assert.ok(discover.result.supportedVersions.includes(MODERN));
  assert.deepEqual(discover.result._meta['io.modelcontextprotocol/serverInfo'], {
    name: 'stdio-fixture',
    version: '1.0.0',
  });
  assert.equal(discover.result.instructions, 'Use album_lookup to find a sample album by slug.');

  assert.equal(list.id, 1);
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name),
    ['album_lookup', 'wait'],
  );
  assert.doesNotMatch(JSON.stringify(list), /PRIVATE_TOOL_SENTINEL/);

  assert.equal(call.id, 2);
  assert.deepEqual(call.result.structuredContent, {
    result: { kind: 'found', album: { slug: 'first-light', title: 'First Light' } },
  });
  const { code, unread, trailing } = await fixture.end();
  assert.equal(code, 0);
  assert.deepEqual(unread, []);
  assert.equal(trailing, '');
  assertJsonRpcOnly(fixture.raw);
  assert.match(fixture.stderr(), /fixture closed/);
});

test('stdio serves the 2025 initialize handshake, discovery and calls on one pinned connection', async () => {
  const fixture = startFixture();
  fixture.send(legacyInitialize());
  const [initialized] = await fixture.read(1);
  assert.equal(initialized.result.protocolVersion, '2025-11-25');
  assert.deepEqual(initialized.result.serverInfo, { name: 'stdio-fixture', version: '1.0.0' });
  assert.equal(initialized.result.instructions, 'Use album_lookup to find a sample album by slug.');

  // A notification is answered with nothing.
  fixture.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  fixture.send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  fixture.send({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'album_lookup', arguments: { slug: 'nothing-here' } },
  });
  const [list, call] = await fixture.read(2);
  assert.equal(list.id, 2);
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name),
    ['album_lookup', 'wait'],
  );
  assert.equal(call.id, 3);
  assert.deepEqual(call.result.structuredContent, { result: { kind: 'missing' } });
  const { code, unread } = await fixture.end();
  assert.equal(code, 0);
  assert.deepEqual(unread, []);
  assertJsonRpcOnly(fixture.raw);
});

test('the official SDK client connects over stdio and calls a tool', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fixturePath],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'stdio-test', version: '1.0.0' });
  await client.connect(transport);
  try {
    assert.deepEqual(client.getServerVersion(), { name: 'stdio-fixture', version: '1.0.0' });
    assert.equal(client.getInstructions(), 'Use album_lookup to find a sample album by slug.');
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['album_lookup', 'wait'],
    );
    const result = await client.callTool({
      name: 'album_lookup',
      arguments: { slug: 'first-light' },
    });
    assert.deepEqual(result.structuredContent, {
      result: { kind: 'found', album: { slug: 'first-light', title: 'First Light' } },
    });
  } finally {
    await client.close();
  }
});

test('unsupported and malformed protocol versions are rejected without a silent fallback', async () => {
  const fixture = startFixture();
  fixture.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    params: { _meta: envelope('2099-01-01') },
  });
  fixture.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: { _meta: { 'io.modelcontextprotocol/protocolVersion': 42 } },
  });
  const [unsupported, malformed] = await fixture.read(2);
  assert.equal(unsupported.id, 1);
  assert.equal(unsupported.error.code, -32022);
  assert.deepEqual(unsupported.error.data, { supported: [MODERN], requested: '2099-01-01' });
  assert.equal(malformed.id, 2);
  assert.equal(malformed.error.code, -32602);
  // The connection stays open for a valid opening.
  fixture.send(modern(3, 'tools/list'));
  const [list] = await fixture.read(1);
  assert.equal(list.id, 3);
  assert.equal(list.result.tools.length, 2);
  await fixture.end();
  assertJsonRpcOnly(fixture.raw);
});

test('a line that is not JSON writes nothing to stdout and the connection continues', async () => {
  const fixture = startFixture();
  fixture.send('this is not json');
  fixture.send(modern(1, 'tools/list'));
  const [list] = await fixture.read(1);
  assert.equal(list.id, 1);
  const { unread } = await fixture.end();
  assert.deepEqual(unread, []);
  assertJsonRpcOnly(fixture.raw);
});

test('legacy reject mode answers initialize with the unsupported-version error', async () => {
  const fixture = startFixture(['--reject-legacy']);
  fixture.send(legacyInitialize());
  const [rejected] = await fixture.read(1);
  assert.equal(rejected.error.code, -32022);
  assert.deepEqual(rejected.error.data.supported, [MODERN]);
  fixture.send(modern(2, 'tools/list'));
  const [list] = await fixture.read(1);
  assert.equal(list.result.tools.length, 2);
  await fixture.end();
  assertJsonRpcOnly(fixture.raw);
});

test('concurrent calls are answered independently, each by its own id', async () => {
  const fixture = startFixture();
  fixture.send(modern(1, 'tools/call', { name: 'wait', arguments: { ms: 400, tag: 'slow' } }));
  fixture.send(modern(2, 'tools/call', { name: 'wait', arguments: { ms: 10, tag: 'fast' } }));
  fixture.send(
    modern(3, 'tools/call', { name: 'album_lookup', arguments: { slug: 'first-light' } }),
  );
  const replies = await fixture.read(3);
  // The slow call was sent first and answers last; the other two do not wait for it.
  assert.equal(replies[2].id, 1);
  assert.deepEqual(replies[2].result.structuredContent, { result: { tag: 'slow' } });
  const byId = new Map(replies.map((reply) => [reply.id, reply]));
  assert.deepEqual(byId.get(2).result.structuredContent, { result: { tag: 'fast' } });
  assert.equal(byId.get(3).result.structuredContent.result.kind, 'found');
  await fixture.end();
  assertJsonRpcOnly(fixture.raw);
});

test('deadlines, hidden tools and invalid input fail without leaking or running hidden bindings', async () => {
  const fixture = startFixture();
  fixture.send(modern(1, 'tools/call', { name: 'wait', arguments: { ms: 3000, tag: 'late' } }));
  fixture.send(modern(2, 'tools/call', { name: 'delete', arguments: { accountId: 'a' } }));
  fixture.send(modern(3, 'tools/call', { name: 'album_lookup', arguments: { slug: 'NOT VALID' } }));
  const replies = await fixture.read(3);
  const byId = new Map(replies.map((reply) => [reply.id, reply]));
  assert.equal(byId.get(1).result.isError, true);
  assert.match(byId.get(1).result.content[0].text, /deadline/);
  assert.equal(byId.get(2).error.code, -32602);
  assert.match(byId.get(2).error.message, /not found/);
  assert.equal(byId.get(3).result.isError, true);
  await fixture.end();
  assert.doesNotMatch(fixture.stderr(), /PRIVATE_TOOL_EXECUTED/);
  assert.match(fixture.stderr(), /fixture tool failure: deadline-exceeded/);
  assertJsonRpcOnly(fixture.raw);
});

test('a message over maxMessageBytes closes the connection and reports out of band', async () => {
  const fixture = startFixture();
  fixture.send(
    modern(1, 'tools/call', { name: 'album_lookup', arguments: { slug: 'a'.repeat(5000) } }),
  );
  const [code] = await fixture.exited;
  assert.equal(code, 0);
  assert.deepEqual(fixture.raw, []);
  assert.match(fixture.stderr(), /exceeded maximum size of 4096 bytes/);
  assert.match(fixture.stderr(), /fixture closed/);
});

test('closing stdin ends the server process cleanly', async () => {
  const fixture = startFixture();
  const { code, unread, trailing } = await fixture.end();
  assert.equal(code, 0);
  assert.deepEqual(unread, []);
  assert.equal(trailing, '');
  assert.match(fixture.stderr(), /fixture closed/);
});

const echo = defineCapability({
  identity: { namespace: 'example', name: 'echo', majorVersion: 1 },
  description: 'Echo a word.',
  input: fromZod(z.object({ word: z.string() })),
  output: fromZod(z.object({ word: z.string() })),
  risk: 'read',
  access: { kind: 'public' },
});
const protectedRead = defineCapability({
  identity: { namespace: 'example', name: 'secret', majorVersion: 1 },
  description: 'A protected read.',
  input: fromZod(z.object({})),
  output: fromZod(z.object({ ok: z.boolean() })),
  risk: 'read',
  access: { kind: 'protected', scopes: ['secret:read'] },
});
const registry = createCapabilityRegistry(
  [echo, protectedRead],
  [
    bindCapability(echo, { id: 'echo', targets: ['server'], execute: async (input) => input }),
    bindCapability(protectedRead, {
      id: 'secret',
      targets: ['server'],
      execute: async () => ({ ok: true }),
    }),
  ],
);
const allowAll = { caller: { kind: 'anonymous' }, authorization: { authorize: () => true } };

function inProcess(options) {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = '';
  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    text += chunk;
  });
  const server = serveMcpStdio(registry, { input, output, ...options });
  return {
    server,
    input,
    async messages(count) {
      for (let tries = 0; tries < 100; tries += 1) {
        const lines = text.split('\n').filter((line) => line !== '');
        if (lines.length >= count) return lines.map((line) => JSON.parse(line));
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`expected ${count} messages, got: ${text}`);
    },
  };
}

test('serveMcpStdio requires an explicit local caller policy and validates its options', () => {
  assert.throws(() => serveMcpStdio(registry, {}), /requires resolveExecutionContext/);
  assert.throws(() => serveMcpStdio(registry), /requires resolveExecutionContext/);
  const base = {
    resolveExecutionContext: () => allowAll,
    input: new PassThrough(),
    output: new PassThrough(),
  };
  assert.throws(() => serveMcpStdio(registry, { ...base, maxMessageBytes: 10 }), RangeError);
  assert.throws(() => serveMcpStdio(registry, { ...base, deadlineMs: 0 }), RangeError);
  assert.throws(
    () => serveMcpStdio(registry, { ...base, serverInfo: { name: '', version: '1' } }),
    /serverInfo/,
  );
  assert.throws(() => serveMcpStdio(registry, { ...base, legacy: 'maybe' }), /legacy/);
  assert.throws(() => serveMcpStdio(registry, { ...base, toolName: () => 'same' }), /unique name/);
});

test('stdio lists only public reads, even when the local policy authorizes everything', async () => {
  const session = inProcess({ resolveExecutionContext: () => allowAll });
  session.input.write(`${JSON.stringify(modern(1, 'tools/list'))}\n`);
  session.input.write(
    `${JSON.stringify(modern(2, 'tools/call', { name: 'example_secret_v1', arguments: {} }))}\n`,
  );
  const [list, call] = await session.messages(2);
  assert.equal(list.result.tools.length, 1);
  assert.match(list.result.tools[0].name, /echo/);
  assert.equal(call.error.code, -32602);
  await session.server.close();
  await session.server.closed;
});

test('canDiscover narrows stdio discovery, and a failing context resolver fails the call', async () => {
  const failures = [];
  const session = inProcess({
    resolveExecutionContext: () => {
      throw new Error('LOCAL_POLICY_SENTINEL');
    },
    canDiscover: (definition) => definition.identity.name === 'echo',
    onToolFailure: (failure) => failures.push(failure),
  });
  session.input.write(`${JSON.stringify(modern(1, 'tools/list'))}\n`);
  const [list] = await session.messages(1);
  const name = list.result.tools[0].name;
  session.input.write(
    `${JSON.stringify(modern(2, 'tools/call', { name, arguments: { word: 'hi' } }))}\n`,
  );
  const [, call] = await session.messages(2);
  assert.equal(call.result.isError, true);
  assert.doesNotMatch(JSON.stringify(call), /LOCAL_POLICY_SENTINEL/);
  assert.equal(failures[0].reason, 'context-unavailable');

  const hidden = inProcess({
    resolveExecutionContext: () => allowAll,
    canDiscover: () => false,
  });
  hidden.input.write(`${JSON.stringify(modern(1, 'tools/list'))}\n`);
  const [empty] = await hidden.messages(1);
  assert.deepEqual(empty.result.tools, []);
  await session.server.close();
  await hidden.server.close();
});

test('closed settles when the input ends', async () => {
  const session = inProcess({ resolveExecutionContext: () => allowAll });
  session.input.end();
  await session.server.closed;
});

test('the HTTP adapter accepts serverInfo and instructions too', async () => {
  const handler = createMcpHandler(registry, {
    serverInfo: { name: 'http-fixture', version: '2.0.0' },
    instructions: 'HTTP instructions.',
  });
  const response = await handler(
    new Request('http://127.0.0.1/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(legacyInitialize()),
    }),
  );
  const body = await response.text();
  const json = JSON.parse(
    body.startsWith('{')
      ? body
      : body
          .split('\n')
          .find((line) => line.startsWith('data:'))
          .slice(5),
  );
  assert.deepEqual(json.result.serverInfo, { name: 'http-fixture', version: '2.0.0' });
  assert.equal(json.result.instructions, 'HTTP instructions.');
  assert.throws(
    () => createMcpHandler(registry, { serverInfo: { name: 'x', version: '' } }),
    /serverInfo/,
  );
});

const changeRecord = defineCapability({
  identity: { namespace: 'example', name: 'record.change', majorVersion: 1 },
  title: 'Change a record',
  description: 'Change a record.',
  input: fromZod(z.object({ outcome: z.enum(['ok', 'declared', 'thrown', 'slow']) })),
  output: fromZod(z.object({ subject: z.string() })),
  risk: 'write',
  access: { kind: 'protected', scopes: ['record:write'] },
});
const removeRecord = defineCapability({
  identity: { namespace: 'example', name: 'record.remove', majorVersion: 1 },
  description: 'Remove a record.',
  input: fromZod(z.object({})),
  output: fromZod(z.object({ removed: z.boolean() })),
  risk: 'destructive',
  access: { kind: 'protected', scopes: ['record:remove'] },
});

function localRegistry() {
  return createCapabilityRegistry(
    [echo, protectedRead, changeRecord, removeRecord],
    [
      bindCapability(echo, { id: 'echo', targets: ['server'], execute: async (input) => input }),
      bindCapability(protectedRead, {
        id: 'secret',
        targets: ['server'],
        execute: async () => ({ ok: true }),
      }),
      bindCapability(changeRecord, {
        id: 'change',
        targets: ['server'],
        execute: async ({ outcome }, context) => {
          if (outcome === 'declared') {
            throw new CapabilityError({
              code: 'NO_GRANT',
              message: 'Create a grant first.',
              details: { status: 403, request_id: 'req_1' },
            });
          }
          if (outcome === 'thrown') throw new Error('PRIVATE_EXCEPTION_SENTINEL');
          if (outcome === 'slow') await new Promise((resolve) => setTimeout(resolve, 200));
          return { subject: context.caller.subject };
        },
      }),
      bindCapability(removeRecord, {
        id: 'remove',
        targets: ['server'],
        execute: async () => ({ removed: true }),
      }),
    ],
  );
}

const localPerson = {
  caller: { kind: 'authenticated', subject: 'person-1', scopes: [] },
  authorization: { authorize: () => true },
};
const byName = (definition) => definition.identity.name.replace('.', '_');

async function connectLocal(options, version) {
  const input = new PassThrough();
  const output = new PassThrough();
  const server = serveMcpStdio(localRegistry(), {
    input,
    output,
    toolName: byName,
    resolveExecutionContext: () => localPerson,
    ...options,
  });
  const client = new Client(
    { name: 'stdio-test', version: '1.0.0' },
    version === undefined ? {} : { versionNegotiation: { mode: { pin: version } } },
  );
  let pending = '';
  const transport = {
    async start() {
      output.setEncoding('utf8');
      output.on('data', (chunk) => {
        pending += chunk;
        const lines = pending.split('\n');
        pending = lines.pop();
        for (const line of lines) transport.onmessage?.(JSON.parse(line));
      });
    },
    async send(message) {
      input.write(`${JSON.stringify(message)}\n`);
    },
    async close() {
      input.end();
      transport.onclose?.();
    },
  };
  await client.connect(transport);
  return { client, server };
}

const listed = async (client) => (await client.listTools()).tools.map((tool) => tool.name).sort();

test('discoverProtected lists protected reads and writes, and destructive ones only when exposed', async () => {
  const asked = [];
  const local = await connectLocal({
    discoverProtected: (definition) => {
      asked.push(definition.identity.name);
      return true;
    },
  });
  assert.deepEqual(await listed(local.client), ['echo', 'record_change', 'secret']);
  assert.deepEqual(asked, ['secret', 'record.change']);
  await assert.rejects(local.client.callTool({ name: 'record_remove', arguments: {} }), {
    code: -32602,
  });
  await local.client.close();

  const surfaceExposure = { mcp: { destructive: ['example:record.remove@1'] } };
  const exposed = await connectLocal({ discoverProtected: () => true, surfaceExposure });
  assert.deepEqual(await listed(exposed.client), [
    'echo',
    'record_change',
    'record_remove',
    'secret',
  ]);
  const removed = await exposed.client.callTool({ name: 'record_remove', arguments: {} });
  assert.deepEqual(removed.structuredContent, { result: { removed: true } });
  await exposed.client.close();

  // Exposure alone lists nothing, and only the value true does.
  for (const discoverProtected of [
    undefined,
    () => false,
    () => 'yes',
    () => {
      throw new Error('LOCAL_POLICY_SENTINEL');
    },
  ]) {
    const hidden = await connectLocal({ discoverProtected, surfaceExposure });
    assert.deepEqual(await listed(hidden.client), ['echo']);
    await hidden.client.close();
  }
});

test('a listed write is still authorized on every call', async () => {
  let allowed = true;
  const { client } = await connectLocal({
    discoverProtected: () => true,
    resolveExecutionContext: () => ({
      ...localPerson,
      authorization: { authorize: ({ risk }) => risk === 'read' || allowed },
    }),
  });
  const change = () => client.callTool({ name: 'record_change', arguments: { outcome: 'ok' } });
  assert.deepEqual((await change()).structuredContent, { result: { subject: 'person-1' } });
  allowed = false;
  const denied = await change();
  assert.equal(denied.isError, true);
  assert.equal(denied.content[0].text, 'Capability not found.');
  await client.close();
});

test('a declared error reaches the client in both eras, and any other exception stays hidden', async () => {
  for (const version of [undefined, MODERN]) {
    const failures = [];
    const { client } = await connectLocal(
      {
        discoverProtected: () => true,
        deadlineMs: 100,
        onToolFailure: (failure) => failures.push(failure),
      },
      version,
    );
    const { tools } = await client.listTools();
    assert.equal(tools.find((tool) => tool.name === 'record_change').title, 'Change a record');
    const call = (outcome) => client.callTool({ name: 'record_change', arguments: { outcome } });
    const declared = await call('declared');
    assert.equal(declared.isError, true);
    assert.equal(declared.content[0].text, 'NO_GRANT: Create a grant first.');
    assert.deepEqual(declared.structuredContent, {
      error: {
        code: 'NO_GRANT',
        message: 'Create a grant first.',
        status: 403,
        request_id: 'req_1',
      },
    });
    const thrown = await call('thrown');
    assert.equal(thrown.isError, true);
    assert.equal(thrown.structuredContent, undefined);
    assert.doesNotMatch(JSON.stringify(thrown), /PRIVATE_EXCEPTION_SENTINEL/);
    assert.match((await call('slow')).content[0].text, /the write may have completed/);
    assert.deepEqual(
      failures.map(({ reason, errorCode }) => [reason, errorCode]),
      [
        ['handler-failed', 'NO_GRANT'],
        ['handler-failed', undefined],
        ['deadline-exceeded', undefined],
      ],
    );
    assert.doesNotMatch(JSON.stringify(failures), /Create a grant|req_1|SENTINEL/);
    await client.close();
  }
});

test('ending the connection or cancelling a call aborts the binding at once', async () => {
  for (const stop of ['close', 'cancel']) {
    const failures = [];
    let started;
    const running = new Promise((resolve) => {
      started = resolve;
    });
    let stopped;
    const aborted = new Promise((resolve) => {
      stopped = resolve;
    });
    const hanging = defineCapability({
      identity: { namespace: 'example', name: 'hang', majorVersion: 1 },
      description: 'Run until it is aborted.',
      input: fromZod(z.object({})),
      output: fromZod(z.object({})),
      risk: 'read',
      access: { kind: 'public' },
    });
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.setEncoding('utf8').on('data', (chunk) => {
      text += chunk;
    });
    const timers = () =>
      process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length;
    const before = timers();
    const server = serveMcpStdio(
      createCapabilityRegistry(
        [hanging],
        [
          bindCapability(hanging, {
            id: 'hang',
            targets: ['server'],
            execute: (_, { signal }) =>
              new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => {
                  reject(new Error('aborted'));
                  stopped();
                });
                started();
              }),
          }),
        ],
      ),
      {
        input,
        output,
        toolName: byName,
        deadlineMs: 300_000,
        resolveExecutionContext: () => allowAll,
        onToolFailure: (failure) => failures.push(failure),
      },
    );
    input.write(`${JSON.stringify(modern(1, 'tools/call', { name: 'hang', arguments: {} }))}\n`);
    await running;
    assert.equal(timers(), before + 1);
    if (stop === 'close') input.end();
    else {
      const message = { jsonrpc: '2.0', method: 'notifications/cancelled' };
      const params = { requestId: 1, _meta: envelope() };
      input.write(`${JSON.stringify({ ...message, params })}\n`);
    }
    await aborted;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(timers(), before, 'the deadline timer is gone');
    assert.deepEqual(
      failures.map(({ toolName, reason }) => [toolName, reason]),
      [['hang', 'cancelled']],
    );
    assert.equal(text, '');
    await server.close();
  }
});
