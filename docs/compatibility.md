# Compatibility and evidence

To wrap a working site’s existing operation, follow [adopt an existing site](adopt-existing-site.md).

Agent Native `1.5.0`, with the existing stable capability contracts retained from `1.0.0`. The table describes the exact local fixtures and hosts
that were tested; it is not a claim for all releases of a runtime or every client.

| Surface | Runnable check | Verified boundary |
| --- | --- | --- |
| Static Astro | `npm run example:e01` | Astro 7.3.5 static build and simulated WebMCP lifecycle; native Chrome 155 WebMCP (opt-in feature) [evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-023-native-webmcp-chrome.md) |
| Astro on-demand | `npm run example:e02` | Astro 7.3.5 with its existing Node adapter, HTTP route and official MCP SDK client |
| Next App Router | `npm run example:e03` | Next 16.3.8 on Node, production route smoke and browser artifact scan |
| Cloudflare Worker | `npm run example:e04` | Wrangler 4.147.0 local workerd, HTTP/OpenAPI and official MCP SDK client |
| Node/Hono | `npm run example:e05` | Hono 4.13.28 and Node adapter 2.1.13 on loopback |
| Browser-only WebMCP | `npm run example:e06` | Simulated `document.modelContext` and native Chrome 155 with the opt-in `WebMCP` feature; ordinary button fallback in default Chrome |
| Deployed protected MCP | [Domain Expansion evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/gate-2-domain-expansion.md) | Cloudflare Worker with Neon in production: official MCP SDK client 2.3.0 and Claude Code 2.1.285 against `https://domains.uppercut-labs.com/mcp`, with bearer tokens, grants, typed outcomes and a rollback drill |
| Commercial agent hosts over MCP | `node test/uan023-agent-host.mjs agy` or `claude` (opt-in inference) | Antigravity CLI 1.2.14/1.3.3 and Claude Code 2.1.286 called the E04 flagship tool, with found and invalid cases ([evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-023-commercial-agent-hosts.md)) |
| MCP connector | `npm run example:e14` | Official SDK client over stdio and HTTP in both protocol versions; not connected to claude.ai or ChatGPT |
| MCP Apps | `npm run example:e09` | Official ext-apps App/AppBridge fixture and local MCP client; no commercial host claim |
| Cursor harness | `npm run proof:cursor -- --model MODEL` (explicit inference opt-in; local proof passed 2026-12-06) | Provider-free suite against a fake SDK module and a type comparison with `@cursor/sdk` 1.5.5 and 1.7.0; one live local run with Composer 2.5 on Apple silicon macOS; no live cloud run; [evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/cursor-harness.md) |
| Codex local harness | `npm run proof:codex -- --model gpt-5.6-luna` (explicit inference opt-in) | CLI 0.145.0, managed ChatGPT login, two file writes and same-thread resume across processes; [evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/codex-harness.md) |

Use Node.js 22 or newer and `npm ci` at the repository root before a listed command.
Each command packs the package into an independent exported project; the root
`npm run check` runs all fourteen examples on Node 22 and 24 in CI.
The [example coverage manifest](https://github.com/uppercut-labs/agent-native/blob/main/docs-site/coverage.json) maps all E01-E14 scripts, source,
guides, negative probes, requirements and the CI gate. A malformed input or denied request
is part of each example's test, not a successful operation to copy into an application.

For a missing optional peer, install the exact adapter dependency in
[installation](installation.md). For an inert route, check the application's adapter, runtime
and route mapping in [frameworks](frameworks.md). Native browser support is verified only in
Chrome 155 with WebMCP opted in; a simulated `modelContext` cannot prove other browsers. See
[support and limitations](support-and-limitations.md) for the release boundary.
