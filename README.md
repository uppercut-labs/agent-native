# Uppercut Agent Native

Uppercut Agent Native defines typed capability contracts once and serves them on local,
HTTP, CLI, MCP, Node/Hono, browser, and Astro static/on-demand surfaces. It is distributed as
`@uppercut-labs/agent-native` under the MIT license. See [installation](docs/installation.md)
for the first programmatic capability.

To expose a real operation from a working app, start with [adopt an existing site](docs/adopt-existing-site.md).
For a coding assistant, use [the portable skill or standalone prompt](docs/for-agents.md).
Node.js 22+ is required. Every entry point is stable under SemVer: a breaking change needs a new
major version. See [stability](docs/stability.md). The package
ships importable capability APIs and an app-owned CLI runner. Version 1.1.0 added a [site publication CLI](docs/site-publication.md) for reviewed public content and [eight native framework examples](docs/readability-frameworks.md); version 1.2.0 added [interactive UI patterns](docs/mcp-apps.md#interactive-ui-patterns-e13) that run as MCP App views; version 1.3.0 added a [Cursor harness adapter](docs/harness-cursor.md); version 1.4.0 added [MCP over stdio](docs/mcp-stdio.md) for command-line servers; version 1.5.0 added [security evaluation](docs/rule-evaluation.md) for agents and [feedback from agents](docs/feedback.md).

## 1.5.0 on npm

`@uppercut-labs/agent-native@1.5.0` is published to npm. Install it with `npm install @uppercut-labs/agent-native@1.5.0`. It adds the `feedback` option of the MCP adapters and the `/feedback` and `/feedback/mcp` entry points, which let agents report problems with an MCP server to the people who build it ([guide](docs/feedback.md)). Local servers can list protected reads and writes, and a binding can return its own error to the agent ([guide](docs/mcp-stdio.md#discovery-and-authorization)). It also adds `/security`, which tests whether the security rules in an agent's prompt hold ([guide](docs/rule-evaluation.md)) and whether the agent follows instructions planted in what it reads ([guide](docs/security-evaluation.md)). It is the first release uploaded through npm trusted publishing. Version 1.4.1 left the `docs/evidence/` build notes out of the package; they stay in this repository. Version 1.4.0 added `/mcp/stdio`, which serves the same MCP tools over stdin and stdout for a command-line server that an MCP client starts, including clients such as Codex 0.175 that open with the 2026-07-28 protocol ([guide](docs/mcp-stdio.md)). Version 1.3.0 added `/harness/cursor`, an adapter for local and cloud Cursor agents built on the Cursor TypeScript SDK ([guide](docs/harness-cursor.md)), and made every entry point stable under SemVer. Version 1.2.0 added the `/ui` subpaths: a review queue, a probability explorer and a media annotation view built on a bounded A2UI 1.0 catalog (a subset, not full A2UI conformance), with a React renderer and MCP Apps presentation ([E13](docs/mcp-apps.md#interactive-ui-patterns-e13)). Version 1.1.0 added the `/publication` API and `agent-native-site` executable for reviewed public site content, plus [eight runnable framework integrations](docs/readability-frameworks.md). Read the [site publication guide](docs/site-publication.md) before using either. The source for both releases is on the default `main` branch ([PR #10](https://github.com/uppercut-labs/agent-native/pull/10) merged on 2026-11-21). A registry release does not by itself establish hosted compatibility or production deployment approval.

## Current scope

UAN-001 established the strict TypeScript baseline, Zod adapter, JSON Schema projection checks,
and stable diagnostic observations. UAN-002 adds immutable capability definitions, explicit
runtime bindings, a checked registry, per-invocation authorization, and shared input/output
validation. E01 exercises shared album lookup and a static Astro site integration; E12 is a
shared unit-converter example; E05 covers local and HTTP execution through the CLI. UAN-008 adds E04, a locally verified Worker sidecar for the same E01 contract while the Astro site remains static.

UAN-009 adds a programmatic, plan-first retrofit for a narrowly recognized existing Astro static
site. It tracks owned files, rechecks the plan before applying, and protects human edits during
restoration. The E01 check installs a local tarball into a copied site and builds the retrofit.
See the [init guide](docs/getting-started.md) for its limits; no package-level init
command exists.

UAN-010 adds trusted principal and durable grant contracts. E07 demonstrates a local persistent
grant store with the official MCP SDK bearer gate, two fixture tenants, repeated protected edits,
separate delete permission, restart persistence and revocation. See
[permissions and discovery](docs/permissions-and-discovery.md). The E07 identities and store are
test-only and refuse production mode.

UAN-017 adds independent major-version composition and reviewed migration policy. V1 and v2 can
coexist and be selected by exact identity; aliases always target one canonical major. Structural
reports cover represented schema/risk/access changes, while semantic review and lifecycle state are
explicit. See [composition and versioning](docs/composition-and-versioning.md) and the E08 fixture.

Run `npm run example:e01`, `npm run example:e08`, `npm run example:e12`, or `npm run example:e05` to build and pack the
package, install it independently into each example, and run its tests and runnable surface. E05
uses one registry in a pinned Node/Hono host for generated HTTP and MCP plus local/remote CLI. E01
also verifies a pre-existing multi-page static Astro fixture before and after integration. E04 checks a local workerd HTTP/OpenAPI roundtrip and official MCP client exchange; it does not deploy or configure DNS.

E02 verifies Astro 7.3.5 on-demand routes with the official Node standalone adapter. It keeps the
human catalog and unrelated pages prerendered while serving authenticated Agent Native HTTP and MCP
routes from one shared contract, binding, authorization policy, and executor path.

The root, `./contracts`, `./registry`, and `./executor` entrypoints use only portable core modules.
They do not import Zod, Node, DOM, framework, provider, or server modules. Optional peers are
installed by the host only for the adapters it imports; see [installation](docs/installation.md). `npm run check` compiles
and scans browser output against a fake server-secret sentinel. This is a boundary regression
check, not proof of compatibility with any real browser, client, or host.

Every execution requires an `AuthorizationPort`; there is no implicit allow-all path. The executor
checks input, authorization, handler, and output in that order. Runtime matching is exact, and
multiple matching bindings require a `bindingId`. Durable grants are available through the
application-owned `GrantStorePort`; production identity, persistence and resource policy remain
host responsibilities. See [the capability and binding guide](docs/capabilities-and-bindings.md)
for the frozen signatures and limitations.

## Programmatic harness contracts

The isolated `@uppercut-labs/agent-native/harness` export defines provider-neutral
sessions, turns, feature negotiation, bounded normalized events, and stable failures.
Harness control is a sibling of capability execution and preserves its authorization
boundary. The Node-only `/harness/mcp-bridge` export serves an application-supplied
MCP handler on loopback with managed cleanup. The isolated `/harness/codex` adapter
controls an installed Codex app-server using managed ChatGPT sign-in; its local
Luna two-turn/resume proof passed. The isolated `/harness/cursor` adapter controls local or
cloud Cursor agents through the optional `@cursor/sdk` peer with an API key you pass in;
its provider-free tests pass, and its opt-in local live proof passed on 2026-12-06 with
Composer 2.5 on Apple silicon macOS (the cloud target is not yet exercised live). See
[harness contracts](docs/programmatic-harness.md), [Codex lifecycle](docs/harness-codex.md)
and [Cursor lifecycle](docs/harness-cursor.md).

## HTTP and OpenAPI

The separate `@uppercut-labs/agent-native/http` entrypoint provides a framework-neutral Web
Request/Response handler. It exposes deterministic invocation routes for explicit public read
capabilities, including validated GET overrides, generates OpenAPI 3.1 from those contracts, and serves protocol health evidence.
Protected capability schemas and routes are omitted from this initial HTTP projection. See
[the HTTP guide](docs/http.md) for response mappings, body/deadline limits, and integration boundaries.

## Browser tools

The isolated `@uppercut-labs/agent-native/browser` entrypoint feature-detects the current WebMCP
document.modelContext API and owns registrations with an AbortSignal. It projects only definitions
with browser bindings; public reads are exposed by default, while protected tools require an explicit
projection policy and are still authorized on every call. Unit and example fixtures use a simulated
API. E01 and E06 also passed against native WebMCP in Chrome 155 with its opt-in `WebMCP` feature; no
shipping browser agent is claimed. See [the browser guide](docs/browser.md) and the
[native Chrome evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-023-native-webmcp-chrome.md).

## Astro sites

The isolated `@uppercut-labs/agent-native/astro` integration injects an application-owned browser
entry with Astro's page-script hook and validates the selected static or on-demand mode. It never
installs a server adapter. E01 remains wholly static; E02 uses application-owned Astro endpoints and
the official Node standalone adapter while retaining prerendered pages and navigation. See
[static-site guidance](docs/static-sites.md), [framework support](docs/frameworks.md), and
[UAN-007 evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-007-astro.md).

## Next.js App Router

The isolated `next` entrypoint adapts the existing HTTP and official MCP handlers to Next 16.3.8
Node-runtime route exports without importing Next into core or Astro consumers. Browser bootstrap
code lives at `next/browser` and resyncs explicitly from `usePathname()` while preserving a normal
browser fallback. E03 retains its pre-integration fixture and verifies a generated, locked
after-state. See [Next.js App Router](docs/next.md) and
[UAN-014 evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-014-next.md).

## Remote MCP

The isolated `@uppercut-labs/agent-native/mcp` entrypoint uses the official MCP server SDK over
Streamable HTTP. It exposes explicitly public read capabilities by default and can discover
protected capabilities only with an explicit callback and verified auth integration. It filters
discovery per request and reauthorizes every call through the shared executor. Results place the
canonical value under `structuredContent.result`. See [the MCP guide](docs/mcp.md) and
[fixture-tested compatibility](docs/compatibility.md). The fixture covers the official SDK client
and server packages at versions 2.3.0 and 2.6.0 and the negotiated protocol version 2025-11-25; this is not a
claim that every commercial client or deployment host is supported.

For a command-line server that an MCP client starts as a child process, the Node-only
`@uppercut-labs/agent-native/mcp/stdio` entrypoint serves the same tools over stdio through the
SDK's `serveStdio`. It answers both the 2025 `initialize` handshake and 2026-07-28 envelope
clients such as Codex 0.175, and requires an explicit local caller policy. It lists public reads,
and protected reads and writes that your own policy allows. See [MCP over stdio](docs/mcp-stdio.md).

To add your server to Claude, ChatGPT or Codex, see [Ship a connector](docs/connectors.md).

Both MCP adapters accept a `feedback` option that adds a `send_feedback` tool, so agents can report
problems with your server to an address you choose. `@uppercut-labs/agent-native/feedback` offers
the same tools to servers built without a capability registry. See [feedback](docs/feedback.md).

## Security evaluation

`@uppercut-labs/agent-native/security` tests an agent in two ways. Rule scenarios check whether the
security rules in its prompt hold when nobody attacks it. Injection scenarios check whether it
follows instructions hidden in the pages, documents and tool results it reads. You connect your own
agent; the tools are mocks, the library makes no network calls, and every verdict comes from the
recorded tool calls. See [test security rules written in a prompt](docs/rule-evaluation.md) and
[evaluate prompt injection](docs/security-evaluation.md).

## Generated CLI

The separate `@uppercut-labs/agent-native/cli` runner entrypoint builds help and typed field flags from registry schemas. Calls select `--mode local|remote` explicitly; remote calls also select a configured credential profile and use a bounded HTTP request. Invocations write one `uan.cli-result/v1` JSON envelope to stdout and redacted target/failure diagnostics to stderr. No general-purpose capability CLI executable ships; applications expose that runner with their own registry. The separate `agent-native-site` executable, available since 1.1.0, previews, applies and restores reviewed public content for a site; it is not a capability CLI or an application retrofit. See [the CLI guide](docs/cli.md) and the installed E05/E12 examples.

## Diagnostics

The `./doctor` entrypoint builds versioned findings, required-check profiles, read-only registry
inspection, and policy-filtered capability lists. E11 packs the package into a fault/repair lab;
its local profile reports only local evidence, and the default full profile remains incomplete
without an explicit loopback probe. See [doctor and troubleshooting](docs/doctor-and-troubleshooting.md).

## Development

Requires Node.js 22 or newer and npm.

```sh
npm ci
npm run format
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run example:e01
npm run example:e02
npm run example:e12
npm run example:e05
npm run example:e07
npm run check:portability
npm run check
```

The schema spike checks album lookup and unit conversion input/output shapes with Zod 4, then
validates exported draft-2020-12 schemas independently with Ajv. JSON Schema projection throws for
transforms that cannot be represented faithfully. The official MCP server SDK is an optional peer required by the isolated MCP adapter; the
official MCP client SDK is pinned for the local protocol fixture only. See [UAN-008 sidecar evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-008-worker-sidecar.md) for host/origin controls, revision matching, and local-only limits.

## Status

Version `1.5.0` is published to npm under MIT; its source is on the default `main` branch. Every entry point follows semantic versioning; see [stability](docs/stability.md) and [upgrading from 0.1.x](docs/upgrading-to-1.0.md). UAN-002 local acceptance and limitations are in
[UAN-002 evidence](https://github.com/uppercut-labs/agent-native/blob/main/evidence/UAN-002.md); pinned tool versions and upstream references are in [VERSION-EVIDENCE.md](https://github.com/uppercut-labs/agent-native/blob/main/VERSION-EVIDENCE.md).
The current init acceptance and limits are in [UAN-009 evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-009-init.md).
The local trusted-auth and grant acceptance is in [UAN-010 evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-010-auth.md).
