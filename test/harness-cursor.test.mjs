import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { assertHarnessSupport } from '@uppercut-labs/agent-native/harness';
import { createCursorHarnessAdapter } from '@uppercut-labs/agent-native/harness/cursor';
import { API_KEY, SENTINEL, createFakeCursorSdk } from './fixtures/cursor-sdk-fake.mjs';

const GITHUB_URL = 'https://github.com/example-org/example-repo';

async function setup(overrides = {}, fake = createFakeCursorSdk()) {
  const workspace = await realpath(await mkdtemp(path.join(tmpdir(), 'cursor-fixture-')));
  const options = {
    apiKey: API_KEY,
    model: 'fixture-model',
    local: {},
    sdk: fake.sdk,
    requestTimeoutMs: 1000,
    turnTimeoutMs: 2000,
    shutdownTimeoutMs: 200,
    ...overrides,
  };
  return {
    fake,
    workspace,
    options,
    adapter: createCursorHarnessAdapter(options),
    cleanup: () => rm(workspace, { recursive: true, force: true }),
  };
}
async function drain(stream) {
  const events = [];
  for await (const event of stream) events.push(event);
  return events;
}
const types = (events) => events.map((event) => event.type);
const rejection = (reason) => ({ reason });

test('describe advertises only configured targets and working features', async () => {
  const local = createCursorHarnessAdapter({
    apiKey: API_KEY,
    model: 'm',
    local: {},
    sdk: createFakeCursorSdk().sdk,
  });
  const descriptor = await local.describe();
  assert.deepEqual(descriptor, {
    provider: 'cursor',
    targets: ['local'],
    features: ['resume', 'cancel', 'usage'],
  });
  assert(Object.isFrozen(descriptor) && Object.isFrozen(descriptor.targets));
  assertHarnessSupport(descriptor, 'local', 'cancel');
  assert.throws(() => assertHarnessSupport(descriptor, 'cloud'), rejection('unsupported-target'));
  assert.throws(
    () => assertHarnessSupport(descriptor, 'local', 'mcp'),
    rejection('unsupported-feature'),
  );

  const both = createCursorHarnessAdapter({
    apiKey: API_KEY,
    model: 'm',
    local: { mcpServers: { bridge: { url: 'http://127.0.0.1:4000/mcp' } } },
    cloud: {
      repository: { url: GITHUB_URL, startingRef: 'main' },
      mcpServers: {
        app: {
          type: 'http',
          url: 'https://mcp.example.test/mcp',
          headers: { Authorization: 'Bearer x' },
        },
      },
    },
    sdk: createFakeCursorSdk().sdk,
  });
  assert.deepEqual(await both.describe(), {
    provider: 'cursor',
    targets: ['local', 'cloud'],
    features: ['resume', 'cancel', 'usage', 'mcp'],
  });
  // MCP is advertised only when every enabled target has its own servers.
  const partial = createCursorHarnessAdapter({
    apiKey: API_KEY,
    model: 'm',
    local: { mcpServers: { bridge: { url: 'http://127.0.0.1:4000/mcp' } } },
    cloud: { repository: { url: GITHUB_URL, startingRef: 'main' } },
    sdk: createFakeCursorSdk().sdk,
  });
  assert(!(await partial.describe()).features.includes('mcp'));
});

test('factory validation requires explicit credentials, model and target configuration', () => {
  const base = { apiKey: API_KEY, model: 'm', local: {}, sdk: createFakeCursorSdk().sdk };
  const cloud = { repository: { url: GITHUB_URL, startingRef: 'main' } };
  const invalid = [
    {},
    { ...base, apiKey: undefined },
    { ...base, apiKey: '' },
    { ...base, apiKey: 'short' },
    { ...base, apiKey: `${API_KEY} extra` },
    { ...base, model: undefined },
    { ...base, model: 'bad model!' },
    { ...base, modelParams: {} },
    { ...base, modelParams: { 'bad id': 'x' } },
    { ...base, modelParams: { fast: '' } },
    { ...base, modelParams: { fast: false } },
    { ...base, local: undefined },
    { ...base, local: { sandbox: 'yes' } },
    { ...base, sdk: {} },
    { ...base, sdk: { Agent: { create() {} } } },
    { ...base, requestTimeoutMs: 0 },
    { ...base, turnTimeoutMs: 3_600_001 },
    { ...base, shutdownTimeoutMs: 10_001 },
    { ...base, local: undefined, cloud: undefined },
    { ...base, cloud: { repository: { url: 'http://github.com/o/r', startingRef: 'main' } } },
    {
      ...base,
      cloud: { repository: { url: 'https://token@github.com/o/r', startingRef: 'main' } },
    },
    { ...base, cloud: { repository: { url: `${GITHUB_URL}?x=1`, startingRef: 'main' } } },
    { ...base, cloud: { repository: { url: GITHUB_URL, startingRef: '' } } },
    { ...base, cloud: { repository: { url: GITHUB_URL } } },
    { ...base, cloud: { ...cloud, autoCreatePR: 'yes' } },
    { ...base, local: { mcpServers: {} } },
    { ...base, local: { mcpServers: { 'bad name': { url: 'http://127.0.0.1/mcp' } } } },
    { ...base, local: { mcpServers: { x: { command: 'npx' } } } },
    { ...base, local: { mcpServers: { x: { url: 'ftp://example.test/mcp' } } } },
    { ...base, local: { mcpServers: { x: { type: 'stdio', url: 'http://127.0.0.1/mcp' } } } },
    { ...base, cloud: { ...cloud, mcpServers: { x: { url: 'https://example.test/mcp' } } } },
    {
      ...base,
      cloud: {
        ...cloud,
        mcpServers: { x: { url: 'http://example.test/mcp', headers: { A: 'b' } } },
      },
    },
  ];
  for (const options of invalid) {
    assert.throws(() => createCursorHarnessAdapter(options), rejection('invalid-request'));
  }
  assert.doesNotThrow(() => createCursorHarnessAdapter({ ...base, local: undefined, cloud }));
});

test('the API key comes only from factory configuration and never reaches output', async () => {
  const previous = process.env.CURSOR_API_KEY;
  process.env.CURSOR_API_KEY = 'cursor_AMBIENT_ENV_SENTINEL';
  const logged = [];
  const originals = {};
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    originals[method] = console[method];
    console[method] = (...values) => logged.push(values.map(String).join(' '));
  }
  const context = await setup();
  try {
    assert.throws(
      () => createCursorHarnessAdapter({ model: 'm', local: {}, sdk: context.fake.sdk }),
      rejection('invalid-request'),
    );
    const session = await context.adapter.openSession({
      target: 'local',
      workspace: context.workspace,
    });
    const events = await drain(context.adapter.runTurn({ session, prompt: 'first' }));
    await assert.rejects(
      drain(context.adapter.runTurn({ session, prompt: 'startup-auth' })),
      (error) => {
        assert.equal(error.reason, 'authentication-required');
        assert.doesNotMatch(
          `${error.message} ${error.stack} ${JSON.stringify(error)}`,
          /SECRET_SENTINEL|AMBIENT/,
        );
        return true;
      },
    );
    await context.adapter.closeSession({ session });
    assert.equal(context.fake.log.created[0].apiKey, API_KEY);
    assert.doesNotMatch(
      JSON.stringify([events, await context.adapter.describe(), session, logged]),
      /SECRET_SENTINEL|AMBIENT/,
    );
    assert.doesNotMatch(JSON.stringify(context.adapter), /SECRET_SENTINEL/);
    assert.equal(logged.length, 0);
  } finally {
    Object.assign(console, originals);
    if (previous === undefined) delete process.env.CURSOR_API_KEY;
    else process.env.CURSOR_API_KEY = previous;
    await context.cleanup();
  }
});

test('Cursor opens a local session, runs two turns, resumes through a new adapter and closes twice', async () => {
  const mcpServers = {
    bridge: { url: 'http://127.0.0.1:4317/mcp', headers: { Authorization: 'Bearer local' } },
  };
  const context = await setup({ local: { mcpServers } });
  const { adapter, workspace, fake } = context;
  let session;
  try {
    session = await adapter.openSession({ target: 'local', workspace });
    assert.deepEqual(Object.keys(session).sort(), ['provider', 'sessionId', 'target']);
    assert.equal(session.provider, 'cursor');
    assert.equal(session.target, 'local');
    assert.match(session.sessionId, /^local-fixture-/);
    const create = fake.log.created[0];
    assert.equal(create.model.id, 'fixture-model');
    assert.deepEqual(create.local, {
      cwd: workspace,
      settingSources: [],
      sandboxOptions: { enabled: true },
    });
    assert.equal(create.cloud, undefined);
    assert.deepEqual(create.mcpServers, {
      bridge: { url: 'http://127.0.0.1:4317/mcp', headers: { Authorization: 'Bearer local' } },
    });

    const first = await drain(adapter.runTurn({ session, prompt: 'first' }));
    assert.deepEqual(types(first), [
      'turn-started',
      'progress',
      'progress',
      'tool',
      'usage',
      'completed',
    ]);
    assert.equal(first.find((event) => event.type === 'usage').quantity, 42);
    assert.equal(first.find((event) => event.type === 'usage').unit, 'tokens');
    assert(first.every((event) => Object.isFrozen(event)));
    assert.equal(new Set(first.slice(1).map((event) => event.turnId)).size, 1);
    assert.doesNotMatch(JSON.stringify(first), new RegExp(SENTINEL));

    const second = await drain(adapter.runTurn({ session, prompt: 'second' }));
    assert.equal(second.at(-1).type, 'completed');
    assert.notEqual(second[0].turnId, first[0].turnId);
    assert.deepEqual(fake.log.sent, ['first', 'second']);

    // Close, then reattach from a different adapter that shares only the provider's store.
    await adapter.closeSession({ session });
    assert.deepEqual(fake.log.disposed, [session.sessionId]);
    await adapter.closeSession({ session });
    assert.equal(fake.log.disposed.length, 1);
    await assert.rejects(
      drain(adapter.runTurn({ session, prompt: 'after' })),
      rejection('session-closed'),
    );

    const another = createCursorHarnessAdapter({ ...context.options });
    const resumed = await another.resumeSession({ session, target: 'local', workspace });
    assert.deepEqual(resumed, session);
    assert.equal(fake.log.resumed.length, 1);
    assert.equal(fake.log.resumed[0].agentId, session.sessionId);
    assert.equal(fake.log.resumed[0].options.local.cwd, workspace);
    assert.equal(fake.log.resumed[0].options.apiKey, API_KEY);
    // Inline MCP servers are not persisted by Cursor, so resume passes them again.
    assert.deepEqual(fake.log.resumed[0].options.mcpServers, create.mcpServers);
    assert.equal(
      (await drain(another.runTurn({ session: resumed, prompt: 'third' }))).at(-1).type,
      'completed',
    );
    // Resuming a live session is a no-op and an active turn blocks it.
    assert.deepEqual(await another.resumeSession({ session, target: 'local', workspace }), session);
    assert.equal(fake.log.resumed.length, 1);
    await another.closeSession({ session });
    await another.closeSession({ session });
    assert.deepEqual(fake.log.disposed, [session.sessionId, session.sessionId]);
  } finally {
    await context.cleanup();
  }
});

test('Cursor can disable the sandbox only through explicit configuration', async () => {
  const context = await setup({ local: { sandbox: false } });
  try {
    const session = await context.adapter.openSession({
      target: 'local',
      workspace: context.workspace,
    });
    assert.deepEqual(context.fake.log.created[0].local.sandboxOptions, { enabled: false });
    await context.adapter.closeSession({ session });
  } finally {
    await context.cleanup();
  }
});

test('Cursor cancels exactly the active turn and honours run-level support', async () => {
  const context = await setup();
  const { adapter, workspace } = context;
  let session;
  try {
    session = await adapter.openSession({ target: 'local', workspace });
    await assert.rejects(
      adapter.cancelTurn({ session, turnId: 'none' }),
      rejection('turn-not-found'),
    );
    const turn = adapter.runTurn({ session, prompt: 'hang' });
    const started = (await turn.next()).value;
    assert.equal(started.type, 'turn-started');
    await assert.rejects(
      drain(adapter.runTurn({ session, prompt: 'overlap' })),
      rejection('turn-active'),
    );
    await assert.rejects(
      adapter.resumeSession({ session, target: 'local', workspace }),
      rejection('turn-active'),
    );
    await assert.rejects(
      adapter.cancelTurn({ session, turnId: 'wrong' }),
      rejection('turn-not-found'),
    );
    await adapter.cancelTurn({ session, turnId: started.turnId });
    const rest = await drain(turn);
    assert.deepEqual(types(rest).slice(-1), ['cancelled']);
    assert.equal(
      rest.filter((event) => ['completed', 'failed', 'cancelled'].includes(event.type)).length,
      1,
    );
    assert.equal(context.fake.log.cancels, 1);
    // A cancelled turn leaves the session usable.
    assert.equal(
      (await drain(adapter.runTurn({ session, prompt: 'next' }))).at(-1).type,
      'completed',
    );

    const unsupported = adapter.runTurn({ session, prompt: 'cancel-unsupported' });
    const second = (await unsupported.next()).value;
    await assert.rejects(
      adapter.cancelTurn({ session, turnId: second.turnId }),
      rejection('unsupported-feature'),
    );
    assert.equal(context.fake.log.cancels, 1);
    await unsupported.return();
  } finally {
    if (session) await adapter.closeSession({ session });
    await context.cleanup();
  }
});

test('closing a session during a turn cancels it and still ends with one terminal event', async () => {
  const context = await setup();
  let session;
  try {
    session = await context.adapter.openSession({ target: 'local', workspace: context.workspace });
    const turn = context.adapter.runTurn({ session, prompt: 'hang' });
    await turn.next();
    await context.adapter.closeSession({ session });
    const rest = await drain(turn);
    assert.equal(
      rest.filter((event) => ['completed', 'failed', 'cancelled'].includes(event.type)).length,
      1,
    );
    assert.equal(context.fake.log.disposed.length, 1);
  } finally {
    await context.cleanup();
  }
});

test('unsupported targets, features and unknown sessions fail with stable reasons', async () => {
  const context = await setup();
  const { adapter, workspace } = context;
  const session = await adapter.openSession({ target: 'local', workspace });
  try {
    await assert.rejects(adapter.openSession({ target: 'cloud' }), rejection('unsupported-target'));
    await assert.rejects(
      adapter.resumeSession({ session: { ...session, target: 'cloud' }, target: 'cloud' }),
      rejection('unsupported-target'),
    );
    await assert.rejects(
      adapter.openSession({ target: 'remote', workspace }),
      rejection('invalid-request'),
    );
    const foreign = { ...session, provider: 'codex' };
    await assert.rejects(
      drain(adapter.runTurn({ session: foreign, prompt: 'x' })),
      rejection('session-not-found'),
    );
    await assert.rejects(
      adapter.closeSession({ session: foreign }),
      rejection('session-not-found'),
    );
    await assert.rejects(
      drain(adapter.runTurn({ session: { ...session, sessionId: 'unknown' }, prompt: 'x' })),
      rejection('session-not-found'),
    );
    await assert.rejects(
      drain(adapter.runTurn({ session: { ...session, target: 'cloud' }, prompt: 'x' })),
      rejection('session-not-found'),
    );
    for (const prompt of ['', '   ', 'x'.repeat(65_537), 42]) {
      await assert.rejects(
        drain(adapter.runTurn({ session, prompt })),
        rejection('invalid-request'),
      );
    }
    await assert.rejects(
      adapter.resumeSession({
        session: { ...session, provider: 'codex' },
        target: 'local',
        workspace,
      }),
      rejection('session-not-found'),
    );
    await assert.rejects(
      adapter.resumeSession({
        session: { ...session, target: 'cloud' },
        target: 'local',
        workspace,
      }),
      rejection('session-not-found'),
    );
    await assert.rejects(
      adapter.resumeSession({
        session: { ...session, sessionId: 'bc-abc' },
        target: 'local',
        workspace,
      }),
      rejection('invalid-request'),
    );
  } finally {
    await adapter.closeSession({ session });
    await context.cleanup();
  }
});

test('a startup failure throws a stable reason while a failed run is a terminal event', async () => {
  const context = await setup();
  const { adapter, workspace } = context;
  let session;
  try {
    session = await adapter.openSession({ target: 'local', workspace });
    const startup = [
      ['startup-auth', 'authentication-required'],
      ['startup-key', 'authentication-required'],
      ['startup-github', 'authentication-required'],
      ['startup-retry', 'provider-unavailable'],
      ['startup-limit', 'provider-unavailable'],
      ['startup-fatal', 'provider-failed'],
      ['startup-config', 'invalid-request'],
      ['startup-usage', 'provider-unavailable'],
      ['startup-busy', 'turn-active'],
      ['startup-plain', 'provider-failed'],
    ];
    for (const [prompt, reason] of startup) {
      await assert.rejects(drain(adapter.runTurn({ session, prompt })), (error) => {
        assert.equal(error.reason, reason, prompt);
        assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, new RegExp(SENTINEL));
        assert.equal(error.cause, undefined);
        return true;
      });
    }
    await assert.rejects(
      drain(adapter.runTurn({ session, prompt: 'startup-usage' })),
      /no usage available/,
    );
    // The run never started, so the same session still works.
    assert.equal(
      (await drain(adapter.runTurn({ session, prompt: 'first' }))).at(-1).type,
      'completed',
    );

    const failed = await drain(adapter.runTurn({ session, prompt: 'fail' }));
    assert.deepEqual(types(failed).slice(0, 1), ['turn-started']);
    assert.equal(failed.at(-1).type, 'failed');
    assert.equal(failed.at(-1).reason, 'provider-failed');
    assert.doesNotMatch(JSON.stringify(failed), new RegExp(SENTINEL));
    const denied = await drain(adapter.runTurn({ session, prompt: 'fail-auth' }));
    assert.equal(denied.at(-1).reason, 'authentication-required');
    // The agent ran and failed; the session is not torn down.
    assert.equal(
      (await drain(adapter.runTurn({ session, prompt: 'again' }))).at(-1).type,
      'completed',
    );
    assert.equal(context.fake.log.disposed.length, 0);

    await assert.rejects(
      drain(adapter.runTurn({ session, prompt: 'bad-run' })),
      rejection('provider-failed'),
    );
    await assert.rejects(
      drain(adapter.runTurn({ session, prompt: 'x' })),
      rejection('session-closed'),
    );
  } finally {
    if (session) await adapter.closeSession({ session });
    await context.cleanup();
  }
});

test('open and resume translate SDK startup failures and clean up', async () => {
  const context = await setup({ model: 'create-fails' });
  try {
    await assert.rejects(
      context.adapter.openSession({ target: 'local', workspace: context.workspace }),
      (error) => error.reason === 'invalid-request' && !error.message.includes(SENTINEL),
    );
    const hung = createCursorHarnessAdapter({
      ...context.options,
      model: 'create-hangs',
      requestTimeoutMs: 50,
    });
    await assert.rejects(
      hung.openSession({ target: 'local', workspace: context.workspace }),
      rejection('timeout'),
    );
    const ok = createCursorHarnessAdapter({ ...context.options, model: 'fixture-model' });
    const session = await ok.openSession({ target: 'local', workspace: context.workspace });
    await ok.closeSession({ session });
    await assert.rejects(
      ok.resumeSession({
        session: { ...session, sessionId: 'local-missing-1' },
        target: 'local',
        workspace: context.workspace,
      }),
      rejection('session-not-found'),
    );
    // A local store that answers with a different agent must not be treated as this session.
    const fresh = await ok.resumeSession({
      session,
      target: 'local',
      workspace: context.workspace,
    });
    assert.deepEqual(fresh, session);
    await ok.closeSession({ session });
    const stranger = { ...session, sessionId: 'local-unknown-to-store' };
    const before = context.fake.log.disposed.length;
    await assert.rejects(
      ok.resumeSession({ session: stranger, target: 'local', workspace: context.workspace }),
      rejection('session-not-found'),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(context.fake.log.disposed.length, before + 1);
  } finally {
    await context.cleanup();
  }
});

test('a stream that ends without a terminal result is never reported as success', async () => {
  const cases = [
    ['cut', 'timeout'],
    ['wait-never', 'timeout'],
    ['bad-status', 'provider-failed'],
    ['bad-wait', 'provider-failed'],
    ['stream-throws', 'provider-unavailable'],
    ['wait-rejects', 'authentication-required'],
    ['cancel-unsupported', 'timeout'],
  ];
  for (const [prompt, reason] of cases) {
    const context = await setup({ turnTimeoutMs: 120 });
    let session;
    try {
      session = await context.adapter.openSession({
        target: 'local',
        workspace: context.workspace,
      });
      const events = await drain(context.adapter.runTurn({ session, prompt }));
      const terminals = events.filter((event) =>
        ['completed', 'failed', 'cancelled'].includes(event.type),
      );
      assert.equal(events[0].type, 'turn-started', prompt);
      assert.equal(terminals.length, 1, prompt);
      assert.equal(events.at(-1).type, 'failed', prompt);
      assert.equal(events.at(-1).reason, reason, prompt);
      assert.doesNotMatch(JSON.stringify(events), new RegExp(SENTINEL));
      // The run state is unknown, so the adapter-owned agent is released.
      assert.deepEqual(context.fake.log.disposed, [session.sessionId], prompt);
      await assert.rejects(
        drain(context.adapter.runTurn({ session, prompt: 'x' })),
        rejection('session-closed'),
      );
      await context.adapter.closeSession({ session });
    } finally {
      await context.cleanup();
    }
  }
});

test('a missing stream capability falls back to the terminal result', async () => {
  const context = await setup();
  let session;
  try {
    session = await context.adapter.openSession({ target: 'local', workspace: context.workspace });
    const events = await drain(context.adapter.runTurn({ session, prompt: 'no-stream' }));
    assert.deepEqual(types(events), ['turn-started', 'usage', 'completed']);
  } finally {
    if (session) await context.adapter.closeSession({ session });
    await context.cleanup();
  }
});

test('abandoning a turn stream cancels the run and releases the agent', async () => {
  const context = await setup();
  let session;
  try {
    session = await context.adapter.openSession({ target: 'local', workspace: context.workspace });
    const stream = context.adapter.runTurn({ session, prompt: 'hang' });
    await stream.next();
    await stream.return();
    assert.equal(context.fake.log.cancels, 1);
    assert.deepEqual(context.fake.log.disposed, [session.sessionId]);
    await assert.rejects(
      drain(context.adapter.runTurn({ session, prompt: 'x' })),
      rejection('session-closed'),
    );
    // Stopping after the terminal event is not abandonment.
    const other = await context.adapter.openSession({
      target: 'local',
      workspace: context.workspace,
    });
    const finished = context.adapter.runTurn({ session: other, prompt: 'first' });
    let last;
    for await (const event of finished) {
      last = event;
      if (event.type === 'completed') break;
    }
    assert.equal(last.type, 'completed');
    assert.equal(context.fake.log.disposed.length, 1);
    assert.equal(
      (await drain(context.adapter.runTurn({ session: other, prompt: 'more' }))).at(-1).type,
      'completed',
    );
    await context.adapter.closeSession({ session: other });
  } finally {
    await context.cleanup();
  }
});

test('a start that never answers times out and releases the session', async () => {
  const context = await setup({ requestTimeoutMs: 60 });
  let session;
  try {
    session = await context.adapter.openSession({ target: 'local', workspace: context.workspace });
    await assert.rejects(
      drain(context.adapter.runTurn({ session, prompt: 'startup-hang' })),
      rejection('timeout'),
    );
    assert.deepEqual(context.fake.log.disposed, [session.sessionId]);
    await context.adapter.closeSession({ session });
  } finally {
    await context.cleanup();
  }
});

test('events carry only adapter-authored text and never raw provider fields', async () => {
  const context = await setup();
  let session;
  try {
    session = await context.adapter.openSession({ target: 'local', workspace: context.workspace });
    const all = [];
    for (const prompt of ['first', 'fail', 'result-usage', 'bad-usage']) {
      all.push(...(await drain(context.adapter.runTurn({ session, prompt }))));
    }
    const text = JSON.stringify(all);
    assert.doesNotMatch(text, new RegExp(SENTINEL));
    assert.doesNotMatch(text, /call-1|fixture-tool|Authorization/);
    const messages = new Set(
      all.filter((event) => 'message' in event).map((event) => event.message),
    );
    assert.deepEqual([...messages].sort(), [
      'Cursor is preparing the agent.',
      'Cursor is using a tool.',
      'Cursor is working.',
    ]);
    for (const event of all) {
      const allowed = ['type', 'session', 'turnId', 'message', 'reason', 'unit', 'quantity'];
      assert(Object.keys(event).every((key) => allowed.includes(key)));
    }
    // Usage falls back to the terminal result and ignores unreliable values.
    const fallback = all.filter((event) => event.type === 'usage');
    assert.deepEqual(
      fallback.map((event) => event.quantity),
      [42, 42, 7],
    );
    // Status events are bounded and the stream is still drained to its terminal result.
    const crowded = await drain(context.adapter.runTurn({ session, prompt: 'many-tools' }));
    assert.equal(crowded.filter((event) => ['progress', 'tool'].includes(event.type)).length, 256);
    assert.equal(crowded.at(-1).type, 'completed');
  } finally {
    await context.adapter.closeSession({ session }).catch(() => undefined);
    await context.cleanup();
  }
});

test('local requests require an existing absolute workspace and never carry cloud fields', async () => {
  const context = await setup();
  const file = path.join(context.workspace, 'file.txt');
  await writeFile(file, 'x');
  try {
    for (const workspace of [
      undefined,
      '',
      'relative/path',
      path.join(context.workspace, 'absent'),
      file,
      7,
    ]) {
      await assert.rejects(
        context.adapter.openSession({ target: 'local', workspace }),
        rejection('invalid-request'),
      );
    }
    assert.equal(context.fake.log.created.length, 0);
    const session = await context.adapter.openSession({
      target: 'local',
      workspace: context.workspace,
    });
    const other = await mkdtemp(path.join(tmpdir(), 'cursor-other-'));
    try {
      await assert.rejects(
        context.adapter.resumeSession({ session, target: 'local', workspace: other }),
        rejection('invalid-request'),
      );
      await assert.rejects(
        context.adapter.resumeSession({ session, target: 'local' }),
        rejection('invalid-request'),
      );
    } finally {
      await rm(other, { recursive: true, force: true });
    }
    await context.adapter.closeSession({ session });
  } finally {
    await context.cleanup();
  }
});

test('Cursor opens, resumes and cancels a cloud agent from explicit repository configuration', async () => {
  const cloud = {
    repository: { url: GITHUB_URL, startingRef: 'release' },
    mcpServers: {
      app: { url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer cloud' } },
    },
  };
  const fake = createFakeCursorSdk();
  const context = await setup({ local: undefined, cloud }, fake);
  try {
    assert.deepEqual(await context.adapter.describe(), {
      provider: 'cursor',
      targets: ['cloud'],
      features: ['resume', 'cancel', 'usage', 'mcp'],
    });
    // Cloud never accepts a local workspace and never enables the local target implicitly.
    await assert.rejects(
      context.adapter.openSession({ target: 'cloud', workspace: context.workspace }),
      rejection('invalid-request'),
    );
    await assert.rejects(
      context.adapter.openSession({ target: 'local', workspace: context.workspace }),
      rejection('unsupported-target'),
    );
    assert.equal(fake.log.created.length, 0);

    const session = await context.adapter.openSession({ target: 'cloud' });
    assert.equal(session.target, 'cloud');
    assert.match(session.sessionId, /^bc-/);
    const create = fake.log.created[0];
    assert.equal(create.local, undefined);
    assert.deepEqual(create.cloud, {
      repos: [{ url: GITHUB_URL, startingRef: 'release' }],
      autoCreatePR: false,
      skipReviewerRequest: true,
    });
    assert.equal(create.apiKey, API_KEY);
    const events = await drain(context.adapter.runTurn({ session, prompt: 'first' }));
    assert.equal(events.at(-1).type, 'completed');
    await context.adapter.closeSession({ session });

    await assert.rejects(
      context.adapter.resumeSession({
        session: { ...session, sessionId: 'plain-id' },
        target: 'cloud',
      }),
      rejection('invalid-request'),
    );
    const another = createCursorHarnessAdapter({ ...context.options });
    assert.deepEqual(await another.resumeSession({ session, target: 'cloud' }), session);
    assert.equal(fake.log.resumed[0].options.local, undefined);
    assert.deepEqual(fake.log.resumed[0].options.mcpServers, create.mcpServers);
    await assert.rejects(
      another.resumeSession({ session: { ...session, sessionId: 'bc-missing' }, target: 'cloud' }),
      rejection('session-not-found'),
    );
    await another.closeSession({ session });

    const pr = createCursorHarnessAdapter({
      ...context.options,
      cloud: { ...cloud, autoCreatePR: true, skipReviewerRequest: false },
    });
    const opened = await pr.openSession({ target: 'cloud' });
    assert.equal(fake.log.created.at(-1).cloud.autoCreatePR, true);
    assert.equal(fake.log.created.at(-1).cloud.skipReviewerRequest, false);
    await pr.closeSession({ session: opened });
  } finally {
    await context.cleanup();
  }
});

test('a local agent id and a cloud agent id are never mixed up', async () => {
  const fake = createFakeCursorSdk();
  const original = fake.sdk.Agent.create;
  fake.sdk.Agent.create = async (options) => {
    const agent = await original(options);
    return {
      ...agent,
      agentId: options.cloud ? 'not-cloud-shaped' : 'bc-local-shaped',
      [Symbol.asyncDispose]: agent[Symbol.asyncDispose],
    };
  };
  const context = await setup(
    { cloud: { repository: { url: GITHUB_URL, startingRef: 'main' } } },
    fake,
  );
  try {
    await assert.rejects(
      context.adapter.openSession({ target: 'local', workspace: context.workspace }),
      rejection('provider-failed'),
    );
    await assert.rejects(
      context.adapter.openSession({ target: 'cloud' }),
      rejection('provider-failed'),
    );
  } finally {
    await context.cleanup();
  }
});

test('close releases the agent and reports a cleanup failure once', async () => {
  const fake = createFakeCursorSdk();
  const original = fake.sdk.Agent.create;
  fake.sdk.Agent.create = async (options) => {
    const agent = await original(options);
    return {
      agentId: agent.agentId,
      send: agent.send,
      async [Symbol.asyncDispose]() {
        throw new Error(SENTINEL);
      },
    };
  };
  const context = await setup({}, fake);
  try {
    const session = await context.adapter.openSession({
      target: 'local',
      workspace: context.workspace,
    });
    await assert.rejects(context.adapter.closeSession({ session }), (error) => {
      assert.equal(error.reason, 'provider-failed');
      assert.doesNotMatch(error.message, new RegExp(SENTINEL));
      return true;
    });
    await context.adapter.closeSession({ session });
  } finally {
    await context.cleanup();
  }
});

const sdkInstalled = await import('@cursor/sdk').then(
  () => true,
  () => false,
);
test('a missing SDK module reports fixed installation guidance and starts nothing', {
  skip: sdkInstalled && 'the optional peer is installed here',
}, async () => {
  const context = await setup({ sdk: undefined });
  try {
    await assert.rejects(
      context.adapter.openSession({ target: 'local', workspace: context.workspace }),
      (error) =>
        error.reason === 'provider-unavailable' && /Install @cursor\/sdk/.test(error.message),
    );
    assert.deepEqual((await context.adapter.describe()).targets, ['local']);
  } finally {
    await context.cleanup();
  }
});

test('Cursor model parameters are forwarded on create and resume, and absent when unset', async () => {
  const context = await setup({ modelParams: { fast: 'false' } });
  const plain = await setup();
  try {
    const session = await context.adapter.openSession({
      target: 'local',
      workspace: context.workspace,
    });
    await context.adapter.closeSession({ session });
    await context.adapter.resumeSession({
      session,
      target: 'local',
      workspace: context.workspace,
    });
    assert.deepEqual(context.fake.log.created[0].model, {
      id: 'fixture-model',
      params: [{ id: 'fast', value: 'false' }],
    });
    assert.deepEqual(context.fake.log.resumed[0].options.model, context.fake.log.created[0].model);
    await plain.adapter.openSession({ target: 'local', workspace: plain.workspace });
    assert.deepEqual(plain.fake.log.created[0].model, { id: 'fixture-model' });
  } finally {
    await context.cleanup();
    await plain.cleanup();
  }
});

test('the opt-in proof script validates its arguments and runs end to end against an offline module', async () => {
  const script = fileURLToPath(new URL('../scripts/check-cursor-harness.mjs', import.meta.url));
  const fixture = fileURLToPath(new URL('./fixtures/cursor-proof-sdk.mjs', import.meta.url));
  const env = { ...process.env, CURSOR_API_KEY: '' };
  const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });
  for (const args of [
    [],
    ['--model'],
    ['--model', 'bad model'],
    ['--model', 'composer-2'],
    ['--model', 'fixture-model', '--model-param', 'fast', '--sdk-module', 'x'],
    ['--model', 'fixture-model', '--model-param', 'fast=false', '--model-param', 'fast=true'],
  ]) {
    const result = run(args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, /opt-in required/);
    assert.equal(result.stdout, '');
  }
  const result = run(['--model', 'fixture-model', '--sdk-module', fixture]);
  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.provider, 'cursor');
  assert.equal(evidence.offline_fixture, true);
  assert.deepEqual(evidence.model_params, {});
  assert.equal(evidence.first_file_verified, true);
  assert.equal(evidence.second_file_verified, true);
  assert.equal(evidence.same_session_resumed, true);
  assert.deepEqual(evidence.usage_token_snapshots, [42, 42]);
  assert.doesNotMatch(result.stdout, /local-fixture|SECRET/);
});
