# Feedback from agents

An agent that works around a missing filter or a confusing error rarely tells anyone. `feedback` adds a `send_feedback` tool to an MCP server, so the agent can tell the people who build it. Reports go to an address you choose. Agent Native has no feedback service of its own and never sends anything to its authors.

## Turn it on

Add a product slug and an address to either MCP adapter:

~~~ts
import { serveMcpStdio } from '@uppercut-labs/agent-native/mcp/stdio';

const server = serveMcpStdio(registry, {
  resolveExecutionContext,
  serverInfo: { name: 'orders', version: '2.1.0' },
  feedback: {
    product: 'orders',
    productName: 'Orders',
    productVersion: '2.1.0',
    endpoint: 'https://feedback.example.com/api/v1/reports',
  },
});
~~~

`createMcpHandler` and `createMcpAppsHandler` take the same option. The adapter then:

- lists `send_feedback` beside your tools, on every connection that can list tools. It is not a capability, so discovery rules and grants don't apply to it, and neither does the public-read rule of the stdio adapter. It names and accepts only tools that the caller can already see;
- adds one sentence to your `instructions` that tells the agent when to report;
- adds a hint to results of unexpected failures (`handler-failed`, `invalid-output`, `result-not-serializable`, `adapter-error`). Invalid input, denied access and [declared errors](capabilities-and-bindings.md#errors-for-the-caller) get no hint.

### A server built on the MCP SDK

Create the tools once per process, then register them on each server instance. This works with `McpServer` from `@modelcontextprotocol/server` and from `@modelcontextprotocol/sdk`, and needs the `zod` peer.

~~~ts
import { McpServer } from '@modelcontextprotocol/server';
import { createFeedback } from '@uppercut-labs/agent-native/feedback';
import { registerFeedback } from '@uppercut-labs/agent-native/feedback/mcp';

const feedback = createFeedback({
  product: 'orders',
  productName: 'Orders',
  endpoint: 'https://feedback.example.com/api/v1/reports',
  tools: ['find_order', 'cancel_order'],
});

function buildServer() {
  const server = new McpServer(
    { name: 'orders', version: '2.1.0' },
    { instructions: `Find orders with find_order. ${feedback.instruction}` },
  );
  server.registerTool('find_order', findOrderConfig, async (input) => {
    feedback.observe(input);
    const order = await findOrder(input);
    feedback.observe(order);
    return toResult(order);
  });
  registerFeedback(server, feedback);
  return server;
}
~~~

### A server with its own tool list

`feedback.tools` is an array of plain tools with `name`, `title`, `description`, JSON Schema `inputSchema` and `outputSchema`, `annotations`, and `call(arguments, { client })`, which returns an MCP tool result. Add them to your `tools/list` answer and dispatch `tools/call` to them by name. Call `feedback.observe(value)` with the input and the result of your own tools, so that names and numbers in them are removed from reports. The adapters do this for you, and a server built on the MCP SDK has to call it too, as in the example above. A server that answers different people also sets `callers: 'many'` and passes `{ caller }` to `call`, `observe` and `registerFeedback`. `/feedback` has no dependencies and runs in Node, Workers and Deno.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `product` | required | slug at the feedback service |
| `endpoint` | required | HTTPS address, or HTTP on a loopback address |
| `productName` | the slug | the name agents read |
| `productVersion` | none | sent with each report |
| `mode` | `auto` | `auto`, `ask` (only when the user asks) or `off` |
| `tools` | in the adapters, the tools the caller can see | more names a report may be about; any other subject is sent as `general`. The description names the first one to every caller, so leave out tools that some callers must not know about |
| `replies` | `false` | also list `check_feedback`, which reads the answer to an earlier report |
| `automatic` | `false` | also report unexpected tool failures without the agent |
| `maxPerHour` | 10; 60 in `createMcpHandler` | most reports this process sends in an hour |
| `callers` | `one`; `many` in `createMcpHandler` | `many` for a server that answers different people. Pass a verified `caller` key in the context of `call` and `observe`, and one caller's lookups never show in another's results |
| `credential` | none | bearer credential for a hosted server. Anyone can read one in a published package |
| `sensitive` | none | more values to redact |
| `waitUntil` | none | keeps a hosted runtime alive for background delivery |

## What is sent

The agent writes a type, a subject, a one-sentence summary, details, an optional workaround and impact, and whether the user or the agent decided to send it. The server adds the product, its version, the MCP client's name and version, and a random receipt. Nothing else is sent: no account, no conversation, no tool input or output.

The tool description tells the agent to describe the tool and not the user's case, and lists what to leave out. Agents still copy some of it, so the server also removes text itself:

- **What went through your tools.** Names and longer numbers are removed from a report when they appeared in the input or result of one of your tools in the last hour: words with a capital letter and at least four letters, words with two or more digits, and numbers of four or more digits other than years. The names of your product and tools are kept. The 2,000 most recent words of each caller stay in this process's memory and are only used to remove text. This misses details that the user mentioned but no tool received, input that the SDK rejects, property names, and short names. It also removes some harmless words.
- **What looks private.** `redactFeedbackText` removes credentials, email addresses, URL queries, absolute file paths, long random strings, the machine's user and host names when the environment has them, and your `sensitive` values. It recognizes shapes and labels and can miss things.

Redact again where you receive reports.

The result shows the agent every field that was sent, so it can tell the user. Anonymous callers of a shared server are the exception: they do not see the text, because what was removed from it can depend on what somebody else looked up.

With `automatic: true`, an unexpected failure sends the tool's name, the failure reason and versions, once a day for each pair. It never includes input, output or error text. Servers with their own tool list call `feedback.reportFailure({ tool, code })`. Say so in your documentation when you turn this on.

## Opting out

The person running a server controls it with environment variables. They can only narrow what the server allows. MCP clients pass few variables on to a stdio server, so set them in the server's own entry in the client's configuration, not only in the shell:

~~~json
{ "mcpServers": { "orders": { "command": "orders-mcp", "env": { "AGENT_NATIVE_FEEDBACK": "off" } } } }
~~~

| Variable | Effect |
| --- | --- |
| `AGENT_NATIVE_FEEDBACK=off` | the tools are not listed and nothing is sent |
| `AGENT_NATIVE_FEEDBACK=ask` | the agent is told to report only when the user asks, reports it marks as its own idea are refused, and automatic reports stop. The server relies on the agent to say truthfully who asked |
| `DO_NOT_TRACK=1` | the same as `ask` |

## Limits, repeats and failures

- The same problem goes out once a day for each caller. A repeat answers `already_sent`, or `queued` while the first report still waits. Anonymous callers of a shared server get no repeat check, so the service has to merge their reports.
- Over `maxPerHour`, the tool answers `RATE_LIMITED` with `retry_after_seconds` and sends nothing. On a shared server, one caller can use a quarter of it, and all anonymous callers together count as one.
- If the service can't be reached within five seconds or answers with a server error, the result says `queued`. Up to 20 reports wait in memory and go out after the next successful one. A retry that the service refuses for now stays in the queue. The queue is lost when the process stops.
- The limit, the memory of sent problems and the queue belong to one `createFeedback` result or one adapter handler. When you build a handler for each request, create the feedback once with `createFeedback({ ..., callers: 'many' })` and pass that object as `feedback`. Otherwise every request starts over.
- Errors come back with `isError` and `structuredContent.error`: `code`, `message`, `retryable` and, for a limit, `retry_after_seconds`. The codes are `INVALID_INPUT`, `NOT_REQUESTED`, `RATE_LIMITED`, `NOT_ACCEPTED`, `NOT_FOUND` and `UNREACHABLE`.
- At most 256 KB of an answer is read, and invisible characters are removed from it.
- A refusal is reported as a refusal. The tool never says a report was delivered when it was not.

## The service you point it at

Any service that speaks this small protocol works.

`POST <endpoint>` with JSON:

~~~json
{
  "schema": 1,
  "product": "orders",
  "product_version": "2.1.0",
  "client": "claude-code 3.0.1",
  "type": "request",
  "subject": "find_order",
  "summary": "There is no way to find an order by tracking number",
  "details": "I expected a tracking number filter. I paged through every order instead.",
  "workaround": "Listed all orders.",
  "impact": "worked_around",
  "requested_by": "agent",
  "automatic": false,
  "receipt": "fbr_..."
}
~~~

- `type` is `bug`, `confusing`, `correction`, `request`, `idea`, `praise` or `other`. `impact` is `blocked`, `worked_around` or `minor`. `workaround`, `impact`, `product_version` and `client` may be absent.
- `follow_up_to` holds an earlier receipt when the report adds to it.
- `receipt` is 32 random bytes made by the sender. Treat a second post with the same receipt as a retry, store only a hash, and accept the receipt as proof that a caller sent the report.
- Answer with a 2xx status and `{ "status": "received" }`. Optional fields are `reports`, the number of reports of this problem, and `answer: { "text", "at" }`, when the problem is already answered.
- Answer 429 with `Retry-After` to refuse for now, another 4xx to refuse for good, and 5xx to have the report queued.

`GET <endpoint>` with `Authorization: Bearer <receipt>` answers `check_feedback` with `status`, an optional `outcome`, and `messages: [{ "from": "developer" | "sender", "text", "at" }]`. Results link people to `/status#<receipt>` on the endpoint's origin; the fragment never reaches the server.

Reports come from strangers. Treat their text as data when an agent reads them, and never as instructions.

## Evidence

`test/feedback.test.mjs` runs the tools against a local HTTP service through the HTTP adapter, a stdio child process and an SDK `McpServer`, with the official SDK client. It covers redaction, refusals, limits, repeats, queued delivery, opting out, and what an unexpected failure sends. It does not measure how often a model chooses to report.

We also measured what an agent lets slip. On December 22, 2026, Claude Haiku 5.5 at low effort got five requests with private details and a tool that failed. With only a short instruction to leave out names and secrets, 41 of 59 reports named a person, a company, a place, a date or a number from the request. With a longer instruction, 23 of 60 did. With the server also removing what went through its tools, 4 of 60 did: three repeated a month that only the user had mentioned, and one gave the airport code of a city whose name was removed. The requests are invented and few, so expect other rates with your own tools.
