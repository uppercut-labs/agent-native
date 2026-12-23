# Local MCP over stdio

`@uppercut-labs/agent-native/mcp/stdio` serves a capability registry as a local MCP server over standard input and output, the way Codex, Claude Code and other MCP clients start a command-line server. It uses the same tool projection as the [Streamable HTTP adapter](mcp.md): tool names, input and output schemas, annotations, deadlines, failure reporting and the shared executor are identical on both transports.

It needs Node.js 22 or newer and the official server SDK as an optional peer:

~~~sh
npm install @modelcontextprotocol/server@2.6.0
~~~

## Serve a registry

~~~ts
import { serveMcpStdio } from '@uppercut-labs/agent-native/mcp/stdio';

const server = serveMcpStdio(registry, {
  // Required: the caller and authorization for every tool call from this local client.
  resolveExecutionContext: () => ({
    caller: { kind: 'anonymous' },
    authorization: { authorize: (request) => request.risk === 'read' && request.access.kind === 'public' },
  }),
  serverInfo: { name: 'my-cli', version: '1.0.0' },
  instructions: 'Use find_album to look up an album by slug.',
  onError: (error) => process.stderr.write(`mcp: ${error.message}\n`),
});

await server.closed;
~~~

Register the command with a client as a stdio server, for example `codex mcp add my-cli -- my-cli mcp`.

The official SDK's `serveStdio` owns the wire. It reads newline-delimited JSON-RPC, decides each connection's protocol era from its first message, validates every request envelope, and writes only protocol messages to stdout:

- A client that opens with the 2025 `initialize` handshake is served on a 2025-era connection. Set `legacy: 'reject'` to accept only 2026-07-28 clients.
- A client that opens with a 2026-07-28 envelope, such as `server/discover` or `tools/list` carrying `io.modelcontextprotocol/protocolVersion` in `_meta`, is served on a modern connection. Codex 0.175 opens this way.
- An unsupported protocol version is answered with error -32022 and the supported versions; a malformed envelope with -32602. Nothing falls back silently. A line that is not JSON produces no output, and the connection continues.
- The era is decided once. After the opening, the SDK passes every message to the connection's pinned server without deciding the era again.

Stdio has no HTTP headers, so there is no `MCP-Protocol-Version` header to derive. Do not wrap the HTTP handler in a stdio-to-HTTP bridge: a bridge has to learn the version before it can forward the client's first message, and a 2026-07-28 opening reaches the strict HTTP validator without the header.

## Discovery and authorization

`resolveExecutionContext` is required. A stdio client is whoever started the process, and the application decides what that caller may run; there is no anonymous default. It is called for every tool call, and a throw or rejection fails that call as `context-unavailable` without exposing the error.

By default, stdio lists only capabilities whose access is public and whose risk is read, even when the local policy would authorize more. `canDiscover(definition)` can narrow that list; it cannot widen it. A call to a hidden tool name gets the SDK's unknown-tool error and runs no binding.

`discoverProtected(definition)` lists protected reads, writes and destructive capabilities when it returns `true`. A hook that throws hides the capability. Destructive capabilities also need an exact `surfaceExposure` entry, which is checked again at call time. Listing grants nothing: `resolveExecutionContext` still supplies the authorization for every call.

Bearer tokens and grants are HTTP features. On stdio the application identifies the person itself, for example from the sign-in its CLI keeps in the operating system's credential store. One process serves one connection, so read that sign-in once, before serving. When a remote service makes the final decision, let the local check pass and report the service's answer as a `CapabilityError`:

~~~ts
import { bindCapability, CapabilityError, createCapabilityRegistry } from '@uppercut-labs/agent-native';
import { serveMcpStdio } from '@uppercut-labs/agent-native/mcp/stdio';

const session = await readStoredSignIn();
const registry = createCapabilityRegistry(
  [requestOperations],
  [
    bindCapability(requestOperations, {
      id: 'service',
      targets: ['server'],
      execute: async (input) => {
        const response = await session.post('/operations', input);
        if (response.ok) return response.value;
        throw new CapabilityError({
          code: 'SERVICE_REFUSED',
          message: `The service refused: ${response.error.message}`,
          details: { status: response.status, request_id: response.error.requestId },
        });
      },
    }),
  ],
);

await serveMcpStdio(registry, {
  resolveExecutionContext: () => ({
    caller: { kind: 'authenticated', subject: session.subject, scopes: session.scopes },
    // The service checks scopes and grants on every request.
    authorization: { authorize: () => true },
  }),
  discoverProtected: () => true,
  surfaceExposure: { mcp: { destructive: ['devices:operations.request@1'] } },
  deadlineMs: 150_000,
}).closed;
~~~

Without a service behind it, `authorize` is the only check a write gets. Return `true` only for what the person at this computer may do.

The `feedback` option adds a `send_feedback` tool, which is not a capability and is listed beside them ([feedback](feedback.md)).

Discovery is evaluated once per connection, when the SDK builds the connection's server. The HTTP adapter evaluates it per request. Every call still rechecks destructive exposure, and the executor still rechecks authorization.

## Limits, errors and shutdown

| Option | Default | Range |
| --- | --- | --- |
| `deadlineMs` | 10000 | 1 to 300000 |
| `maxMessageBytes` | 1048576 | 1024 to 16777216 |

A call past its deadline gets the same tool error as over HTTP, and its binding receives an aborted signal. A single inbound message larger than `maxMessageBytes` closes the connection; unlike HTTP's per-request 413, there is no way to answer one oversized line and continue.

`onError` receives out-of-band transport and protocol errors; they are never written to stdout, and they are ignored when no hook is set. `onToolFailure` works as it does for HTTP. Bindings must not write to stdout themselves: any stray byte there corrupts the protocol stream. Log to stderr instead.

`closed` settles when the connection ends, because stdin reached end of file, stdout failed, or `close()` was called. Requests still in flight then are not answered: their bindings receive an aborted signal, and their deadline timers no longer keep the process running. The same happens to one call when the client cancels it. `onToolFailure` receives `cancelled` for each. When the server owns the process's stdin (no `input` option), it releases stdin once the connection ends, so the process can exit. Pass `input` and `output` streams to serve another stream pair, such as a test harness.

## Migrate from a stdio-to-HTTP bridge

A CLI that forwards stdio lines into `createMcpHandler` can drop its bridge. Move the handler options across: `deadlineMs`, `toolName`, `surfaceExposure`, `onToolFailure` and `resolveExecutionContext`, which loses its `Request` and `AuthInfo` arguments. Replace any rewriting of the `initialize` result with `serverInfo` and `instructions`, which the HTTP adapter also accepts. Replace `maxRequestBytes` with `maxMessageBytes`.

~~~ts
// Before: stdin lines become in-process Requests to the HTTP handler.
const handler = createMcpHandler(registry, { toolName, deadlineMs: 150_000, resolveExecutionContext });
// After:
await serveMcpStdio(registry, {
  toolName,
  deadlineMs: 150_000,
  maxMessageBytes: 256 * 1024,
  resolveExecutionContext: () => ({ caller: { kind: 'anonymous' }, authorization: publicReads }),
  serverInfo: { name: 'my-cli', version },
  instructions,
}).closed;
~~~

## Evidence

`test/mcp-stdio.test.mjs` spawns the server as a child process and covers the frames Codex 0.175 opens with, the 2025 handshake, the official SDK client, unsupported and malformed versions, non-JSON input, notifications, concurrent calls, deadlines, hidden tools, oversized messages, shutdown and stdout carrying only JSON-RPC. A Codex CLI run on Apple silicon macOS discovered and called a tool through this entry point ([evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/MCP-STDIO-codex.md)).
