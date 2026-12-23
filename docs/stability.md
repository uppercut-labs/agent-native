# Stability and versioning

From 1.0.0, Agent Native follows [semantic versioning](https://semver.org/) for every entry point listed below. A breaking change to any of them needs a new major version. Each change appears in the [changelog](https://github.com/uppercut-labs/agent-native/blob/main/CHANGELOG.md) with a migration note.

## Entry points

| Import specifier | Covers |
| --- | --- |
| `@uppercut-labs/agent-native` | Definitions, bindings, registry, executor, composition, diagnostics, discovery, grants |
| `@uppercut-labs/agent-native/contracts` | `defineCapability`, identities, risk and access |
| `@uppercut-labs/agent-native/registry` | `bindCapability`, `createCapabilityRegistry` |
| `@uppercut-labs/agent-native/executor` | `executeCapability`, callers, authorization port, results |
| `@uppercut-labs/agent-native/composition` | Capability packs, aliases, migrations, surface names |
| `@uppercut-labs/agent-native/diagnostics` | Diagnostic observations |
| `@uppercut-labs/agent-native/auth` | Trusted principals, grant store port, grant authorization |
| `@uppercut-labs/agent-native/schema/zod` | `fromZod` |
| `@uppercut-labs/agent-native/http` | Public-read HTTP and OpenAPI |
| `@uppercut-labs/agent-native/mcp` | Remote MCP over Streamable HTTP |
| `@uppercut-labs/agent-native/mcp/stdio` | Local MCP over stdio (since 1.4.0) |
| `@uppercut-labs/agent-native/feedback` | Feedback tools and redaction (since 1.5.0) |
| `@uppercut-labs/agent-native/feedback/mcp` | Registers the feedback tools on an SDK `McpServer` (since 1.5.0) |
| `@uppercut-labs/agent-native/cli` | Application-owned CLI runner and result schema |
| `@uppercut-labs/agent-native/browser` | WebMCP registration; the browser API it targets is still a draft |
| `@uppercut-labs/agent-native/mcp-apps` | MCP Apps extension; no commercial host rendering is verified |
| `@uppercut-labs/agent-native/astro` | Astro integration, tested against the Astro releases in [installation](installation.md) |
| `@uppercut-labs/agent-native/next` | Next integration, tested against the Next releases in [installation](installation.md) |
| `@uppercut-labs/agent-native/next/browser` | Next browser registration |
| `@uppercut-labs/agent-native/init` | Narrow existing-project init |
| `@uppercut-labs/agent-native/doctor` | Diagnostics checks and report format |
| `@uppercut-labs/agent-native/publication` | Reviewed public-site projections and publication planning (since 1.1.0); separate `agent-native-site` CLI |
| `@uppercut-labs/agent-native/security` | Rule and prompt-injection scenarios, runners and scoring (since 1.5.0). A changed scenario gets a new `version`. A minor release may add scenarios, behaviors and explanation claims |
| `@uppercut-labs/agent-native/harness` | Provider-neutral harness contracts |
| `@uppercut-labs/agent-native/harness/mcp-bridge` | Loopback MCP bridge |
| `@uppercut-labs/agent-native/harness/codex` | Local Codex app-server adapter |
| `@uppercut-labs/agent-native/harness/cursor` | Local and cloud Cursor SDK adapter (since 1.3.0) |
| `@uppercut-labs/agent-native/ui` | Bounded A2UI 1.0 custom-catalog state engine, catalog registry and JSONL decoder (since 1.2.0); not full A2UI conformance |
| `@uppercut-labs/agent-native/ui/patterns` | Review Queue, Parameter Explorer and Media Annotation surface builders (since 1.2.0) |
| `@uppercut-labs/agent-native/ui/presentation` | Capability-to-view registration for MCP Apps resources (since 1.2.0) |
| `@uppercut-labs/agent-native/ui/mcp` | Host-mediated action port and tool-result projection (since 1.2.0) |
| `@uppercut-labs/agent-native/ui/react` | Renderer for an application-supplied React element factory (since 1.2.0) |
| `@uppercut-labs/agent-native/ui/dom` | Dependency-free DOM preview renderer (since 1.2.0) |
| `@uppercut-labs/agent-native/ui/styles` | Light and dark theme tokens and stylesheet (since 1.2.0) |

Paths not listed above, such as `dist/` files, are internal and may change at any time. The package's `exports` map blocks them.

## What counts as a breaking change

The following need a new major version:

- Removing or renaming an export, or making a required parameter or option out of an optional one.
- Narrowing an accepted input type or widening a returned type in a way that breaks existing callers.
- Changing documented behavior a caller can rely on: execution order (input validation, then authorization, then the binding, then output validation), failure reasons, MCP tool naming by default, discovery and authorization outcomes, the result shape, and the HTTP routes and OpenAPI output for public reads.
- Dropping support for a Node.js major line, or for a tested optional peer version line, listed in [installation](installation.md).

The following can ship in a minor version: new exports, new optional options, new fields on returned objects, new failure reasons behind an existing generic client message, and support for new peer or runtime versions. Patch versions fix defects without changing documented behavior. A security fix may tighten behavior in a minor or patch release; the changelog marks it.

Deprecated APIs keep working for at least one minor release, and until the next major, with a changelog note naming the replacement.

## How the guarantee is enforced

`npm run check:api` compares the declaration files reachable from every entry point in the package's `exports` map with `api/stable-api.txt`. A new entry point is covered as soon as it is added to `exports`. Any change fails the check until the baseline is regenerated with `node scripts/check-api.mjs --update` and the change is reviewed against this policy. Comment-only edits do not count. The check runs in CI as part of `npm run check`.

## Runtime and peer support

The package requires Node.js 22 or newer. Optional peers are pinned to the versions the test suite exercises; see [installation](installation.md). Widening a peer range to a newly tested line is a minor change.
