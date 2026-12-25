import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { sharedOptions } from '../src/notes.mjs';
import { startConnector } from '../src/server.mjs';
import { createTestIdentity } from '../src/test-identity.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const launcher = path.join(project, 'launcher', 'launch.mjs');
const ALL_TOOLS = ['create_note', 'delete_note', 'get_note', 'list_notes'];
const ERAS = [undefined, { mode: { pin: '2026-07-28' } }];

let server;
before(async () => {
  server = await startConnector();
});
after(async () => await server.close());

async function connect(transport, versionNegotiation) {
  const client = new Client(
    { name: 'connector-test', version: '1.0.0' },
    versionNegotiation === undefined ? {} : { versionNegotiation },
  );
  await client.connect(transport);
  return client;
}
const overHttp = (token) =>
  new StreamableHTTPClientTransport(new URL('/mcp', server.origin), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
const overStdio = () =>
  new StdioClientTransport({
    command: process.execPath,
    args: [launcher],
    cwd: project,
    env: { NOTES_LAUNCHER_CONFIG: path.join(project, 'launcher', 'launcher.example.json') },
  });
const names = async (client) => (await client.listTools()).tools.map(({ name }) => name).sort();
const call = (client, name, input = {}) => client.callTool({ name, arguments: input });
const milk = { title: 'Milk', body: 'Two litres' };

test('both transports serve the same connector to clients of both protocol versions', async () => {
  for (const era of ERAS) {
    const lists = [];
    for (const transport of [overStdio(), overHttp('ana-token')]) {
      const client = await connect(transport, era);
      try {
        assert.equal(client.getServerVersion().title, 'Notes');
        assert.match(client.getInstructions(), /^Notes keeps short dated notes/);
        assert.deepEqual(await names(client), ALL_TOOLS);
        const { tools } = await client.listTools();
        lists.push(
          tools.map(({ title, annotations, inputSchema }) => [title, annotations, inputSchema]),
        );
        const { id } = (await call(client, 'create_note', milk)).structuredContent.result;
        const read = (await call(client, 'get_note', { id })).structuredContent.result;
        assert.equal(read.body, milk.body);
        assert.deepEqual((await call(client, 'delete_note', { id })).structuredContent.result, {
          deleted: id,
        });
        const gone = await call(client, 'get_note', { id });
        assert.equal(gone.isError, true);
        assert.equal(gone.structuredContent.error.code, 'NOT_FOUND');
        assert.match(gone.content[0].text, /Call list_notes for the current ids/);
      } finally {
        await client.close();
      }
    }
    assert.deepEqual(lists[0], lists[1]);
  }
});

test('each person sees only their own notes', async () => {
  const ana = await connect(overHttp('ana-token'));
  const ben = await connect(overHttp('ben-token'));
  try {
    const { id } = (await call(ana, 'create_note', milk)).structuredContent.result;
    assert.deepEqual((await call(ben, 'list_notes')).structuredContent.result.notes, []);
    for (const tool of ['get_note', 'delete_note']) {
      assert.equal((await call(ben, tool, { id })).structuredContent.error.code, 'NOT_FOUND');
    }
    assert.equal((await call(ana, 'get_note', { id })).structuredContent.result.id, id);
  } finally {
    await ana.close();
    await ben.close();
  }
});

test('a read-only sign-in is asked for the write scope and saves nothing', async () => {
  const reader = await connect(overHttp('ana-read-token'));
  try {
    assert.deepEqual(await names(reader), ['get_note', 'list_notes']);
    const count = async () =>
      (await call(reader, 'list_notes')).structuredContent.result.notes.length;
    const earlier = await count();
    const refused = await call(reader, 'create_note', milk);
    assert.equal(refused.isError, true);
    const [challenge] = refused._meta['mcp/www_authenticate'];
    assert.match(challenge, /error="insufficient_scope"/);
    assert.match(challenge, /scope="notes:read notes:write"/);
    assert.equal(await count(), earlier);
  } finally {
    await reader.close();
  }
});

test('a request without a token learns where to sign in', async () => {
  const refused = await fetch(new URL('/mcp', server.origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(refused.status, 401);
  const [, url] = refused.headers.get('www-authenticate').match(/resource_metadata="([^"]+)"/);
  const metadata = await (await fetch(url)).json();
  assert.equal(metadata.resource, `${server.origin}/mcp`);
  assert.deepEqual(metadata.authorization_servers, ['https://sign-in.example.test']);
});

test('the test identity refuses to run in production', () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.throws(() => createTestIdentity(), /cannot run in production/);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

async function launch(config) {
  const directory = await mkdtemp(path.join(tmpdir(), 'notes-launcher-'));
  try {
    const file = path.join(directory, 'launcher.json');
    await writeFile(file, JSON.stringify(config));
    return spawnSync(process.execPath, [launcher], {
      env: { ...process.env, NOTES_LAUNCHER_CONFIG: file },
      encoding: 'utf8',
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
const script = (source) => [process.execPath, '-e', source];

test('the launcher hands the credential to the server and never prints it', async () => {
  const started = await launch({
    credential: { env: 'NOTES_API_KEY', command: script("console.log('synthetic-secret')") },
    server: script(
      "process.stdout.write(String(process.env.NOTES_API_KEY === 'synthetic-secret'))",
    ),
  });
  assert.deepEqual([started.status, started.stdout, started.stderr], [0, 'true', '']);

  const failed = await launch({
    credential: {
      env: 'NOTES_API_KEY',
      command: script("console.error('synthetic-secret'); process.exit(1)"),
    },
    server: script("process.stdout.write('started')"),
  });
  assert.deepEqual([failed.status, failed.stdout], [3, '']);
  assert.doesNotMatch(failed.stderr, /synthetic-secret/);
});

test('the plugin manifests agree with the server, and the logo fits every host', async () => {
  const json = async (file) =>
    JSON.parse(await readFile(path.join(project, 'plugin', file), 'utf8'));
  const claude = await json('.claude-plugin/plugin.json');
  const codex = await json('.codex-plugin/plugin.json');
  for (const manifest of [claude, codex]) {
    assert.equal(manifest.name, sharedOptions.serverInfo.name);
    assert.equal(manifest.version, sharedOptions.serverInfo.version);
  }
  const { mcpServers } = await json('.mcp.json');
  assert.deepEqual(Object.keys(mcpServers.notes).sort(), ['type', 'url'], 'no key in the config');
  const skill = await readFile(path.join(project, 'plugin/skills/notes/SKILL.md'), 'utf8');
  for (const tool of ALL_TOOLS) assert.match(skill, new RegExp(`\`${tool}\``));

  const logo = await readFile(path.join(project, 'plugin', codex.interface.logo));
  assert.equal(logo.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual([logo.readUInt32BE(16), logo.readUInt32BE(20)], [512, 512]);
  assert.ok(logo.byteLength <= 10_240);
});
