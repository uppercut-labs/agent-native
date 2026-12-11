# MCP over stdio with the Codex CLI

Recorded December 11, 2026 on Apple silicon macOS 27.0 with Node.js 24.22.3, `@modelcontextprotocol/server` 2.3.0 and `@modelcontextprotocol/client` 2.3.0, from commit `da5625a` on the `mcp-stdio` branch, built from a clean `git archive` of that commit with `npm ci`.

## Codex CLI 0.175.0

`test/fixtures/mcp-stdio-server.mjs` served through `serveMcpStdio` was registered for one run with `codex exec -c 'mcp_servers.anprobe.command="<wrapper>"'`, where the wrapper copied stdin and stdout to files. The model was `gpt-6-luna` at low reasoning effort, with a read-only sandbox. The prompt asked Codex to call `album_lookup` with slug `first-light` and reply with the title.

| Check | Result |
| --- | --- |
| Opening message | `server/discover` with `io.modelcontextprotocol/protocolVersion` `2026-07-28` in `_meta`, no prior `initialize` |
| Discovery | Answered with `supportedVersions: ["2026-07-28"]`, the configured instructions and `serverInfo` |
| Tool list | `album_lookup` and `wait`; the protected destructive fixture tool was not listed |
| Tool call | `album_lookup` returned the found album under `structuredContent.result`; Codex replied "First Light" |
| stdout | Only the three JSON-RPC responses; the fixture's stderr was empty |

The run was repeated after the final changes, from the clean build of `da5625a`, with the same three requests and three successful responses.

The three client frames are kept in `test/fixtures/codex-0.175-stdio-opening.jsonl` with Codex's session and turn metadata removed, and `test/mcp-stdio.test.mjs` replays them against a fresh server process.

## Not covered

- Codex inside other applications that embed it was not run against this fixture.
- No client other than Codex 0.175.0 and the official SDK client 2.3.0 was tested.
- Windows and Linux were not tested; every run above was on Apple silicon macOS.
