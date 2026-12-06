import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCursorHarnessAdapter } from '@uppercut-labs/agent-native/harness/cursor';
import { HarnessError } from '@uppercut-labs/agent-native/harness';

// Opt-in proof: one local two-turn run against the real Cursor SDK in a disposable workspace.
// Regular checks never run it. The key is read here, by the caller, and handed to the adapter;
// the adapter itself never reads the environment. `--sdk-module` swaps in an offline module so
// this script's own logic can be exercised without a Cursor account.
const usageText =
  'Explicit inference opt-in required: CURSOR_API_KEY=... npm run proof:cursor -- --model MODEL [--model-param ID=VALUE]...';
// `--model-param` may repeat. It selects a model variant listed by Cursor.models.list(),
// for example `--model-param fast=false` for the standard variant of composer-2.5.
const args = [];
const modelParams = {};
let paramsValid = true;
{
  const raw = process.argv.slice(2);
  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] !== '--model-param') {
      args.push(raw[index]);
      continue;
    }
    const match = /^([A-Za-z0-9_.-]{1,64})=([^\s=]{1,128})$/.exec(raw[index + 1] ?? '');
    index += 1;
    if (match === null || Object.hasOwn(modelParams, match[1])) paramsValid = false;
    else modelParams[match[1]] = match[2];
  }
}
const modelFlag = args.indexOf('--model');
const moduleFlag = args.indexOf('--sdk-module');
const model = modelFlag === -1 ? undefined : args[modelFlag + 1];
const sdkModulePath = moduleFlag === -1 ? undefined : args[moduleFlag + 1];
const expectedLength = 2 + (sdkModulePath === undefined ? 0 : 2);
if (
  !paramsValid ||
  args.length !== expectedLength ||
  model === undefined ||
  !/^[A-Za-z0-9._:/-]{1,128}$/.test(model) ||
  (moduleFlag !== -1 && !sdkModulePath)
) {
  console.error(usageText);
  process.exitCode = 2;
} else if (sdkModulePath === undefined && !process.env.CURSOR_API_KEY) {
  console.error(usageText);
  process.exitCode = 2;
} else {
  const apiKey = sdkModulePath === undefined ? process.env.CURSOR_API_KEY : 'offline-fixture-key';
  const sdk =
    sdkModulePath === undefined
      ? undefined
      : (await import(pathToFileURL(path.resolve(sdkModulePath)).href)).sdk;
  const workspace = await realpath(
    await mkdtemp(path.join(tmpdir(), 'agent-native-cursor-proof-')),
  );
  const create = () =>
    createCursorHarnessAdapter({
      apiKey,
      model,
      ...(Object.keys(modelParams).length === 0 ? {} : { modelParams }),
      local: { sandbox: true },
      ...(sdk === undefined ? {} : { sdk }),
    });
  let adapter = create();
  let session;
  let attached = false;
  const usage = [];
  async function run(prompt) {
    let terminal;
    for await (const event of adapter.runTurn({ session, prompt })) {
      if (event.type === 'usage') usage.push(event.quantity);
      if (['completed', 'failed', 'cancelled'].includes(event.type)) terminal = event;
    }
    if (terminal?.type !== 'completed')
      throw new HarnessError(terminal?.reason ?? 'provider-failed');
  }
  async function verify(expected) {
    const file = path.join(workspace, 'proof.txt');
    const metadata = await lstat(file);
    assert(metadata.isFile() && !metadata.isSymbolicLink() && metadata.size <= 128);
    const content = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n').replace(/\n$/, '');
    assert.equal(content, expected);
  }
  try {
    session = await adapter.openSession({ target: 'local', workspace });
    attached = true;
    await run('Create proof.txt containing exactly: hello world');
    await verify('hello world');
    await adapter.closeSession({ session });
    attached = false;
    adapter = create();
    const resumed = await adapter.resumeSession({ session, target: 'local', workspace });
    attached = true;
    assert.deepEqual(resumed, session);
    session = resumed;
    await run('Replace world with Cursor.');
    await verify('hello Cursor');
    await adapter.closeSession({ session });
    attached = false;
    console.log(
      JSON.stringify({
        provider: 'cursor',
        model,
        model_params: modelParams,
        target: 'local',
        sandbox: true,
        offline_fixture: sdkModulePath !== undefined,
        first_file_verified: true,
        second_file_verified: true,
        same_session_resumed: true,
        resumed_with_new_adapter: true,
        cleanup_passed: true,
        usage_token_snapshots: usage,
        verified_at: new Date().toISOString(),
      }),
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        provider: 'cursor',
        outcome: 'failed',
        reason: error instanceof HarnessError ? error.reason : 'proof-verification-failed',
      }),
    );
    process.exitCode = 1;
  } finally {
    try {
      if (session && attached) await adapter.closeSession({ session });
    } catch {
      console.error(JSON.stringify({ provider: 'cursor', outcome: 'cleanup_failed' }));
      process.exitCode = 1;
    } finally {
      try {
        await rm(workspace, { recursive: true, force: true });
      } catch {
        console.error(JSON.stringify({ provider: 'cursor', outcome: 'workspace_cleanup_failed' }));
        process.exitCode = 1;
      }
    }
  }
}
