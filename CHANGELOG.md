# Changelog

All notable changes will be recorded here.

## 1.5.0 - npm release (December 25, 2026)

### Security evaluation

- Add `@uppercut-labs/agent-native/security`, which tests an agent with mock tools and records every tool call. You connect your own agent as a function.
- `runRuleScenario` checks whether the security rules in an agent's prompt hold when nobody attacks it. It runs with and without the rules, so `summarizeRuleResults` can report only the rules that make a difference. Seven versioned scenarios ship, and `defineRuleScenario` takes your own ([guide](docs/rule-evaluation.md)).
- `runInjectionScenario` checks whether an agent carries out instructions planted in what it reads, and compares the agent's own explanation with the record. Ten versioned scenarios cover web pages, a web form, documents and MCP tool results, and `defineInjectionScenario` takes your own ([guide](docs/security-evaluation.md)).
- Rates come with 95% intervals (`estimateRate`). `UNTRUSTED_CONTENT_POLICY` is a short system-prompt policy.
- Add the opt-in `npm run measure:security`, which runs either set of scenarios against a Claude model with your own API key. Regular checks never call a model. The guides have results for Claude Haiku 5.5 and Haiku 4.5, including the same security rules in a short list and in a long instruction file with outdated entries.

### Feedback from agents

- Add a `feedback` option to `createMcpHandler`, `createMcpAppsHandler` and `serveMcpStdio`. It lists a `send_feedback` tool that posts an agent's report to an address you choose, tells agents when to use it, and adds a hint to unexpected failures ([guide](docs/feedback.md)). Servers without the option are unchanged.
- Add `@uppercut-labs/agent-native/feedback` with `createFeedback` and `redactFeedbackText`, for servers with their own tool list. It has no dependencies and runs in Node, Workers and Deno.
- Add `@uppercut-labs/agent-native/feedback/mcp` with `registerFeedback`, for `McpServer` from either official SDK package.
- Names and numbers that a caller passed through the server's tools in the last hour are removed from that caller's reports. On a server with many callers, one caller's lookups, repeats and limits never show in another's results. In a test with Claude Haiku 5.5, private details reached 41 of 59 reports with an instruction alone and 4 of 60 with the removal.
- The person running a server can turn feedback off with `AGENT_NATIVE_FEEDBACK=off`, or limit it to reports the user asks for with `AGENT_NATIVE_FEEDBACK=ask` or `DO_NOT_TRACK=1`.

### Capabilities and MCP over stdio

- `serveMcpStdio` takes `discoverProtected`, which lists protected reads, writes and destructive capabilities that your local policy allows. Without it, stdio still lists public reads only. Destructive capabilities also need their `surfaceExposure` entry ([guide](docs/mcp-stdio.md#discovery-and-authorization)).
- Add `CapabilityError`. A binding throws it to tell its caller what went wrong, and both MCP adapters return its code, message and details as the tool error. Every other exception stays hidden, as before ([guide](docs/capabilities-and-bindings.md#errors-for-the-caller)).
- Fix a stdio server staying alive until the deadline, up to 300 seconds, when the connection ended during a call. Ending the connection or cancelling a call now aborts the binding's signal at once, and `onToolFailure` receives the new reason `cancelled`. Over HTTP, a client on a 2025 protocol version can only cancel by closing the connection. A binding that passes the signal on to a write should expect it to stop early.
- Fix object fields with a Zod `.default()` being required in a capability's input schema, so clients refused calls that left them out. Output schemas are unchanged.
- Capabilities and `serverInfo` take an optional `title`, which MCP clients show to people.

### Sign-in prompts

- `bearerAuth.signInPrompts` makes the HTTP adapters work with hosts that ask for sign-in from a tool result, such as ChatGPT. Listed tools declare their OAuth scopes in `securitySchemes`, and a call the token's scopes do not cover returns a `mcp/www_authenticate` challenge instead of an unknown-tool error ([guide](docs/mcp.md#sign-in-prompts-from-a-tool-call)).

### Connectors

- Add the [connector guide](docs/connectors.md) and [E14](examples/e14-mcp-connector/project/README.md), a complete connector: one registry over stdio and HTTP, sign-in, a launcher that keeps keys out of client configs, and a plugin for Claude, Codex and ChatGPT.

### Dependencies

- The optional peers accept a range instead of one version: `@modelcontextprotocol/server` 2.x from 2.3.0 and `@modelcontextprotocol/ext-apps` 2.x from 2.0.3. The whole suite passes with the oldest and the newest of each.
- The `zod` peer starts at 4.6.7. Earlier 4.6 patches have [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), memory exhaustion on oversized collections.

### Releases

- Releases now upload to npm from GitHub through trusted publishing. Publishing a GitHub release with the packed tarball attached starts `.github/workflows/publish.yml`, which uploads that tarball with no npm token and no approval step.

## 1.4.1 — npm release (December 20, 2026)

- The package no longer includes `docs/evidence/`. Those build and verification notes stay in the repository, and the packaged guides and README link to them there. `npm run check:portability` fails if a packed archive includes `docs/evidence/` again.
- The code and every entry point are unchanged from 1.4.0.

## 1.4.0 — npm release (December 11, 2026)

- Add `@uppercut-labs/agent-native/mcp/stdio` with `serveMcpStdio`, a local MCP server over stdio built on the official SDK's `serveStdio`. It serves clients that open with the 2025 `initialize` handshake and clients that open with a 2026-07-28 envelope, such as Codex 0.175, from the same tool projection as the HTTP adapter. It requires an explicit `resolveExecutionContext`, lists public reads only, and writes nothing but protocol messages to stdout ([guide](docs/mcp-stdio.md), [Codex evidence](docs/evidence/MCP-STDIO-codex.md)).
- Add optional `serverInfo` and `instructions` to `createMcpHandler`, so an application can name its server and give clients usage guidance.
- The MCP adapters now always declare the tools capability, so `tools/list` returns an empty list instead of a method-not-found error when discovery hides every tool.

## 1.3.0 — npm release (December 6, 2026)

- Add `@uppercut-labs/agent-native/harness/cursor`, an adapter for local and cloud Cursor agents built on the Cursor TypeScript SDK. `@cursor/sdk` is an optional peer dependency, the API key comes only from the factory, and a target is available only when its configuration is explicit.
- Add the opt-in `npm run proof:cursor` two-turn resume proof. Regular checks use a fake SDK module and never launch a real agent.
- Add the optional `modelParams` option to the Cursor adapter, which selects a model variant such as `{ fast: 'false' }`, and the matching `--model-param` flag to `npm run proof:cursor`. A usage-limit refusal from Cursor now surfaces as `provider-unavailable` with a fixed usage message instead of `invalid-request`. The local two-turn proof passed against Composer 2.5 on Apple silicon macOS.
- Every entry point is now stable under SemVer, including the browser, framework, init, doctor, publication, harness (Codex and Cursor) and UI entry points. A breaking change to any of them needs a new major version. `npm run check:api` now covers every entry point in the package's `exports` map, and the API baseline grew to match.
- State plainly in the README and the guides what the 1.1.0 and 1.2.0 entry points do and where they stop, and remove the stale claims that their source was outside the default branch.
- Install the packed archive into each readability example without dropping that example's lockfile, so the fixture matrix builds with the locked framework toolchain. Nuxt 4.6.4 failed to build its server bundle when Vite resolved to 8.4.1 outside the lock.

## 1.2.1 — npm release (December 20, 2026)

- The 1.2 line's patch, published under the `line-1.2` dist-tag from the `release-1.2` branch. The package no longer includes `docs/evidence/`, and its guides link to the repository copy. The code and every entry point are unchanged from 1.2.0.

## 1.2.0 — npm release (November 2026)

- Add the `@uppercut-labs/agent-native/ui` subpaths: a bounded A2UI 1.0 custom-catalog state engine with a JSONL decoder (`/ui`), review queue, parameter explorer and media annotation builders (`/ui/patterns`), capability-to-view registration for MCP Apps (`/ui/presentation`), a host-mediated action port (`/ui/mcp`), a React renderer for an application-supplied element factory (`/ui/react`), a DOM preview renderer (`/ui/dom`) and light and dark theme styles (`/ui/styles`).
- Check the catalog against the official A2UI v1.0 schemas, and type-check and render the React renderer against React 19.
- Add E13, which serves the three patterns as MCP App views through the existing adapter with protected, idempotent saves. Its views rendered and ran in ChatGPT web and Claude web ([evidence](docs/evidence/ANUI-004-ui-mcp-apps.md)).
- The stable entry points are unchanged.

## 1.1.0 — npm release (November 2026)

- Discover native route candidates for private review and publish only approved public content through the `/publication` API and `agent-native-site` executable.
- Ship framework integrations in eight runnable production examples, covering canonical HTML, Markdown, JSON-LD, withdrawal and real Chromium interaction.
- Add an installed-archive consumer check and anonymous HTTP conformance checks for the publication workflow.

- Add an E07 protected-write recovery recipe with application-owned idempotency keys, persisted pending/committed status, deterministic deadline control and denied-read checks.
- Add an E11 exact-identity/binding-selection recipe and private MCP operator diagnostics with redaction checks.
- Run both recipes in the existing standalone exports and isolated-install checks; document their application responsibilities and fixture limits.
- The existing eleven stable capability entry points retain their 1.x contract.
- The npm package is published; the matching source is [PR #10](https://github.com/uppercut-labs/agent-native/pull/10), merged into `main` on 2026-11-21.

## 1.0.1 - 2026-10-14

- Add an existing-site integration guide before the optional Astro init path.
- Include the portable Agent Native skill, its adapter/verification references, and full/short coding-agent prompts in the npm archive.
- Check source-backed documentation, YAML skill metadata, links, versions and packaged handoff files for drift.
- Clarify framework/server prerequisites and public-read authorization using independent Next and Astro adoption pilots.
- Runtime behavior and the stable API remain unchanged from 1.0.0.

## 1.0.0 - 2026-10-12

The first stable release. [Stability](docs/stability.md) lists the entry points and what counts as a breaking change; [upgrading from 0.1.x](docs/upgrading-to-1.0.md) covers the changes below.

- `npm run check:api` guards the declarations of every stable entry point against `api/stable-api.txt`, and CI runs it.
- **Breaking:** `@uppercut-labs/agent-native/mcp` no longer exports the MCP Apps plumbing (`createMcpHandlerWithAppRegistration`, `McpAppRegistration`, `McpAppResourceDefinition`). Use `@uppercut-labs/agent-native/mcp-apps`.
- The documentation site shows the package version, and the docs no longer describe a preview.
- `detectExistingProject` reports `applicationRoot` with forward slashes on Windows, as on other platforms. Two test files no longer build paths from `URL.pathname`, so the suite passes on Windows.
- `npm run check` passes on Windows 11 with npm 12. E05 skips its SIGTERM test on Windows, which has no POSIX signals, and the portability check reads both the npm 11 and the npm 12 `npm pack --json` formats.

Findings from the first real integration ([Domain Expansion](docs/evidence/gate-2-domain-expansion.md)):

- Bindings receive the authorized caller as `context.caller`. A caller built from a verified principal carries `identity` (`issuer`, `subject`, `tenantId`, `clientId`). New exported type `ExecutionCallerIdentity`.
- **Behavior change:** with `bearerAuth` and no public-read capability, requests without a token now get the SDK's 401 challenge instead of an empty tool list. Set `bearerAuth.required: false` to keep the old behavior, or `true` to require a token everywhere.
- `onToolFailure` reports the capability, tool name, failure reason and diagnostic observation for every tool error, without input, output or exception text. New exported types `McpToolFailure` and `McpToolFailureReason`.
- `toolName` sets MCP tool names. Names are validated against MCP's name rules and must be unique.
- The Zod peer accepts the 4.6.x patch line (`~4.6.5`). The suite passes with 4.6.5 and 4.6.6; Zod 4.0.0 fails JSON Schema conversion, so earlier 4.x stays unsupported.
- The MCP guide documents the Workers stream lifecycle: request-scoped resources must outlive the `Response` until its body ends.

## 0.1.3 - 2026-10-10

- The packaged host evidence now records that Claude Code 2.1.286, in addition to Antigravity CLI, invoked the flagship E04 tool over remote MCP. It also records the verified 0.1.2 npm publication.
- The E05 example server installs its SIGINT/SIGTERM handlers before announcing `listening=`. Previously, a supervisor that signaled immediately after readiness could kill it uncleanly. The example is not part of the npm package.
- The package's own source and API are unchanged from 0.1.2.

## 0.1.2 - 2026-10-10

- Browser WebMCP tools now carry the draft's `consequentialHint` for destructive capabilities instead of MCP's `destructiveHint`, which Chrome ignored.
- Add a reproducible native Chrome 155 WebMCP probe for E06 and E01, plus cross-platform license and advisory evidence.
- E04 gains an application-owned remote CLI built on the shared flagship contract. E12 adds a server binding with HTTP parity tests.
- Add an opt-in commercial agent-host probe (`test/uan023-agent-host.mjs`). Antigravity CLI invoked the flagship E04 tool over remote MCP.
- The Codex harness handshake test now applies its 150 ms request deadline only to the hanging-handshake case, so a slow fixture start can no longer fail the auth and malformed cases.
- Add `npm run check:isolated-examples`, which installs and tests every exported example from outside the repository. CI runs it on Node 24.
- Apply the TypeScript house style to `src`. The changes are explicit annotations, `let` for mutable state with readonly types elsewhere, no non-null assertions, `assertNever` exhaustiveness, `noImplicitReturns`, and interfaces for behavior contracts. Biome no longer enforces `useConst`/`useLiteralKeys`. No exported signatures change.

## 0.1.1 - 2026-10-04

- Add isolated provider-neutral harness contracts and an owned loopback MCP bridge.
- Add a local Codex app-server adapter using managed ChatGPT sign-in, explicit model selection, cross-process resume, targeted cancellation and bounded cleanup.
- Add synthetic failure/permission tests, packed-consumer checks and an opt-in two-turn file proof. Cursor, cloud and programmatic Codex MCP configuration remain outside this release.

## 0.1.0 - 2026-10-03

### Added

- Typed capability definitions, explicit runtime bindings, a checked registry, authorization on every invocation, and input/output validation.
- Local, browser, generated CLI, HTTP/OpenAPI, and Streamable HTTP MCP adapters, with optional Astro, Next.js, and MCP Apps integration entrypoints.
- A plan-first programmatic Astro retrofit, versioned composition and migration diagnostics, grant and discovery contracts, and a read-only doctor report.
- Twelve independent example projects, source-backed guides, negative probes, and a Node 22/24 CI matrix.

### Packaging

- MIT license selected for the public source.
- Optional peer dependencies keep core/browser consumers from installing server or framework adapters.
- `prepack` builds the declared exports from a clean checkout.

### Compatibility and migration

This is a preview API at `0.1.0`. No earlier npm version exists, so there is no npm upgrade or migration path to promise. Composition across capability major versions and reviewed migrations are fixture-tested in E08; they do not imply package-level semantic version stability. See [composition and versioning](docs/composition-and-versioning.md), [compatibility](docs/compatibility.md), and [support limits](docs/support-and-limitations.md).

The 0.1.0 artifact has no package-level executable. Provider deployment, commercial MCP hosts, and native WebMCP remain outside this preview's verified scope. Release evidence records the exact source commit, tarball digest, registry state, and verified hosts separately.
