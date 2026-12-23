# Support and limitations

To wrap a working site’s existing operation, follow [adopt an existing site](adopt-existing-site.md).

Agent Native `1.5.0` promises stable contracts for the entry points in [stability](stability.md). The repository documents local fixtures, narrowly verified hosts and one real deployment ([Domain Expansion](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/gate-2-domain-expansion.md)); publication of the package does not certify every production deployment.

## Fixture-tested surfaces

The repository contains local examples for static Astro (E01), Astro on-demand (E02), Next App Router (E03), a Worker sidecar (E04), Node/Hono with CLI (E05), browser-only fallback (E06), protected grants (E07), reusable composition (E08), MCP Apps (E09), existing function retrofit (E10), diagnostics fault lab (E11), shared unit conversion (E12), interactive UI patterns (E13), and a connector with a launcher and a plugin (E14). Open each guide's source links and evidence notes for the pinned environment and exact scope. A fixture result applies to the commit and tools used for that run; it does not imply universal compatibility.

The local MCP checks use official SDK client/server packages. The browser draft checks use a simulated WebMCP API, and E01/E06 also passed in [native Chrome 155 WebMCP](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-023-native-webmcp-chrome.md) with the opt-in feature enabled. E09 exercises the official MCP Apps protocol components locally. E13's views rendered and ran in ChatGPT web and Claude web ([evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/ANUI-004-ui-mcp-apps.md)). Two commercial agent hosts, Antigravity CLI and Claude Code, invoked the flagship E04 tool over remote MCP ([evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-023-commercial-agent-hosts.md)).

## Outside current support

- All fourteen independent example exports and source-backed guide snippets run in CI, but this does not supply real-host evidence.
- Provider deployment, MCP Apps rendering in commercial hosts, shipping browser agents, default-enabled browser WebMCP, physical devices, and outsider installation are not yet certified.
- OAuth issuance, durable production grant storage, application record policy, deployment ownership, and hosting remain application responsibilities.
- Applications own their capability CLI runner. The development branch provides a separate [publication CLI](site-publication.md); see [installation](installation.md).

See [installation](installation.md), [doctor and troubleshooting](doctor-and-troubleshooting.md), [framework support](frameworks.md), [fixture compatibility](compatibility.md), and the individual [adapter surfaces](surfaces.md) for narrower statements. Report documentation problems through the repository's [GitHub issues](https://github.com/uppercut-labs/agent-native/issues); this link uses the actual public repository issue route.
