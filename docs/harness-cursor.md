# Cursor harness

The isolated `@uppercut-labs/agent-native/harness/cursor` export controls Cursor agents
through the Cursor TypeScript SDK (`@cursor/sdk`), on the local machine or on Cursor's
cloud. The application installs `@cursor/sdk` itself; it is an optional peer dependency
and is loaded the first time a session opens. Importing the export or creating the adapter
starts no agent and makes no network call. The adapter ships in
the published package since 1.3.0.

## Installation

Install the SDK next to Agent Native: `npm install @cursor/sdk`. The supported range is
`>=1.5.5 <2.0.0`, the line the adapter was type-checked against; the SDK itself requires
Node 22.13 or newer. A bundler or a test can instead pass an already loaded module as the
`sdk` option. When the module cannot be loaded, `openSession` rejects with
`provider-unavailable` and the fixed message "Cursor SDK unavailable. Install @cursor/sdk
or pass the loaded module as the sdk option."

## Authentication and model selection

Pass `apiKey` to the factory. It can be a Cursor user API key or a team service-account
key. This is the only source: the adapter never reads `CURSOR_API_KEY` or any other
environment variable, and it never logs, emits or places the key in an error. Read the key
from your own secret store and hand it to the factory.

A key Cursor rejects (including one it reports as syntactically invalid) and a missing
GitHub connection for a cloud repository both surface as `authentication-required` with the fixed message "Cursor
rejected the API key or account access. Check the apiKey given to the adapter."

Select `model` explicitly with a model id your account can use (the SDK lists them with
`Cursor.models.list()`). The SDK requires a model for local agents; the adapter requires one
for both targets and never substitutes another.

Some models have variants that differ in speed and price. `Cursor.models.list()` shows each
model's parameters and which variant is the default; for `composer-2.5` the default variant is
`fast=true`. Pass `modelParams` to choose a variant, for example `{ fast: 'false' }`. The
adapter forwards the entries as the SDK's model `params` on create and resume, and sends none
when `modelParams` is absent.

## Configuration

```ts
import { createCursorHarnessAdapter } from '@uppercut-labs/agent-native/harness/cursor';

const adapter = createCursorHarnessAdapter({
  apiKey: apiKeyFromYourSecretStore,
  model: 'a-model-id-from-your-account',
  local: {},
  cloud: {
    repository: { url: 'https://github.com/your-org/your-repo', startingRef: 'main' },
  },
});
```

At least one of `local` and `cloud` is required, and `describe()` advertises exactly the
targets that were configured. The SDK treats an agent with neither as local; the adapter
never relies on that default. It passes exactly one of the two to the SDK for each session.

| Option | Meaning |
| --- | --- |
| `local.sandbox` | Run the agent's tools in Cursor's sandbox. Defaults to `true`; set `false` explicitly to turn it off. |
| `local.mcpServers` | Named URL MCP servers for local agents, passed on every create and resume. |
| `cloud.repository` | One HTTPS repository URL without credentials, query or fragment, and its `startingRef`. |
| `cloud.autoCreatePR` | Defaults to `false`. The adapter opens no pull request unless asked. |
| `cloud.skipReviewerRequest` | Defaults to `true`. No reviewer is requested unless asked. |
| `cloud.mcpServers` | Named HTTPS MCP servers with authentication headers. |
| `sdk` | A loaded `@cursor/sdk` module, used instead of importing the peer. |
| `requestTimeoutMs`, `turnTimeoutMs`, `shutdownTimeoutMs` | See bounds below. |

Local sessions carry an explicit absolute workspace in the request. The adapter canonicalizes
it, requires an existing directory and passes it to the SDK as the agent's working directory.
Ambient Cursor settings (project rules, user and team configuration, plugins, team MCP
servers) are not loaded for local agents. Local tools run with the permissions of the calling
process, which is why the sandbox is on unless you turn it off. Cloud requests carry only the
target. A cloud request that includes a `workspace` is rejected, so a local workspace is
never uploaded; the repository comes only from the factory.

## Lifecycle

```ts
const session = await adapter.openSession({ target: 'local', workspace });
try {
  for await (const event of adapter.runTurn({ session, prompt: 'Create a small example.' })) {
    // Render normalized events; do not publish the opaque session and turn IDs.
  }
} finally {
  await adapter.closeSession({ session });
}
```

| Harness operation | SDK call |
| --- | --- |
| `openSession` | `Agent.create` with the key, model and one of `local` or `cloud` |
| `resumeSession` | `Agent.resume` with the same options and the MCP servers again, because Cursor does not persist inline MCP servers |
| `runTurn` | `agent.send`, then `run.stream()` and `run.wait()` |
| `cancelTurn` | `run.cancel()`, only when `run.supports('cancel')` is true |
| `closeSession` | `agent[Symbol.asyncDispose]()` |

The agent id is the opaque session ID, preserved verbatim. Cloud agent ids start with `bc-`
and local ids never do; a resume request whose id does not match its target is rejected
with `invalid-request`. Resume checks that the SDK returned the same agent id. A local store
that does not know the id answers with a fresh agent, which the adapter disposes and reports
as `session-not-found`. Resume can reattach after `closeSession`, through a new adapter or a
new process; the conversation lives in Cursor's local store for the workspace or in the
cloud. Closing releases adapter-owned resources and deletes no provider history.

A session allows one active turn. Overlapping turns and a resume during a turn are
rejected with `turn-active`.

## Events and failures

`runTurn` yields `turn-started` with the run id as the opaque turn ID, then optional events,
then exactly one terminal event.

| Cursor signal | Harness event |
| --- | --- |
| status `CREATING` or `RUNNING` | `progress` with fixed text, once per change |
| `tool_call` with status `running` | `tool` with the fixed text "Cursor is using a tool." |
| `usage` message, or the run result's usage when the stream sent none | `usage` in `tokens`, from `totalTokens` |
| result status `finished` | `completed` |
| result status `cancelled` | `cancelled` |
| result status `error` | `failed`: `authentication-required` for authentication error codes, otherwise `provider-failed` |

Assistant text, reasoning, tool names, arguments and results, result text, git details,
error messages and every other raw field are never forwarded. Usage values are
nonnegative safe-integer snapshots; invalid values are dropped, and absence means the
provider reported nothing.

The terminal event comes from `run.wait()`, not from the stream. A stream or run that cannot
produce a trustworthy result ends with `failed` and releases the agent: a stream that throws,
a `wait()` that rejects or returns an unknown status, and a turn that outlives
`turnTimeoutMs` (reason `timeout`). The adapter cancels the run when it can. The
session is then closed and can be resumed.

An agent that started and failed (status `error`) is different from a run that never
started. When `agent.send` throws, `runTurn` rejects before `turn-started` with a
`HarnessError`, and the session stays usable.

| SDK error | Reason |
| --- | --- |
| `AuthenticationError`, `IntegrationNotConnectedError`, a rejected key | `authentication-required` |
| `ConfigurationError` with code `usage_limit_exceeded` (no usage or prepaid balance left) | `provider-unavailable` |
| Any other `ConfigurationError` (for example an unknown model id) | `invalid-request` |
| `AgentNotFoundError` | `session-not-found` |
| `AgentBusyError` | `turn-active` |
| Any other SDK error with `isRetryable` | `provider-unavailable` |
| Any other SDK error, or an unknown failure | `provider-failed` |

Messages are fixed by reason. No provider message, error cause or stack is carried.

## Bounds and cleanup

`requestTimeoutMs` (default 30000, 1-300000) bounds create, resume, the start of a turn and
cancel. `turnTimeoutMs` (default 180000, 1-3600000) bounds a whole turn. `shutdownTimeoutMs`
(default 2000, 1-10000) bounds waiting for disposal. Prompts are limited to 65536
characters. A turn emits at most 256 `progress` and `tool` events; the stream is still read
to its end. Late agents or runs that appear after a timeout are cancelled or disposed.

`closeSession` is idempotent for a known session. It cancels an active run, disposes the SDK
agent once and reports a disposal failure once. Abandoning a turn stream before its
terminal event cancels the run and closes the session. Consume streams and close sessions
in `finally`.

## MCP boundary

`describe()` advertises `mcp` only when every enabled target has its own `mcpServers`.
Only URL servers (`http` or `sse`) are accepted, with at most 16 per target. Local
servers may use HTTP or HTTPS, such as the [loopback bridge](harness-mcp-bridge.md). Cloud
servers must use HTTPS and carry at least one authentication header, because Cursor's
infrastructure calls them; a loopback URL is not reachable from the cloud, and no tunnel is
created. Stdio servers are not accepted. Passing a server does not grant application
permissions; capability execution stays a separate authorized plane.

## Acceptance

Provider-free tests drive the adapter with a fake `@cursor/sdk` module and cover opening,
two turns, resume through a new adapter, cancellation, double close, unsupported targets and
features, startup failure against run failure, a stream ending without a result,
raw-field and API-key exclusion, a missing workspace, missing cloud configuration and
mismatched agent ids. The same module types were checked structurally against the published
`@cursor/sdk` 1.5.5 and 1.7.0 declarations. `npm run check:portability` imports the export from a
fresh consumer without the SDK and checks the missing-SDK message.

The local live proof passed on 2026-12-06 with `composer-2.5` (standard variant, `fast=false`)
on Apple silicon macOS with the default `local.sandbox: true`; the
[evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/cursor-harness.md) records the result. To opt into real inference and
Cursor usage in a disposable local workspace:

```sh
CURSOR_API_KEY=your-key npm run proof:cursor -- --model your-model-id
# Choose a variant of the model with one or more --model-param flags:
CURSOR_API_KEY=your-key npm run proof:cursor -- --model composer-2.5 --model-param fast=false
```

The script reads the key and hands it to the adapter. It creates `proof.txt` with
`hello world`, closes the session, resumes it through a new adapter and changes the file to
`hello Cursor`, then prints normalized evidence and removes its workspace. Regular checks
never launch it. Cloud operation is not exercised: during this proof the cloud run was refused with
`usage_limit_exceeded`.
The local sandbox was checked on Apple silicon macOS only; Windows is not exercised. See [version evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/cursor-harness.md) and the
[Cursor SDK documentation](https://cursor.com/docs/api/sdk/typescript).
