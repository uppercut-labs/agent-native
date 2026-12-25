# E14 MCP connector evidence

`npm run example:e14` packs the package, exports the project, installs it with its own lockfile, runs its tests and runs the demo.

The tests use the official MCP client 2.6.0 against the packed archive:

| Check | Result |
| --- | --- |
| Tools, titles, hints, input schemas and instructions over stdio and HTTP | Identical, with a 2025-11-25 client and a 2026-07-28 client |
| A missing note | `NOT_FOUND` in `structuredContent.error` on both transports |
| Two people on the hosted server | Neither reads or deletes the other's notes |
| A token with only `notes:read` | The write tools are not listed. Calling one returns `insufficient_scope` for both scopes and saves nothing |
| No token | 401 with the address of the protected resource metadata, which names the authorization server |
| Launcher | The credential reaches the server's environment. A failing credential command stops it and its output is not shown |
| Plugin | Both manifests match the server's name and version, the connector entry has only a type and a URL, and the logo is a 512 x 512 PNG under 10,240 bytes |

The project was not connected to claude.ai or ChatGPT. That needs a public HTTPS address and an authorization server.
