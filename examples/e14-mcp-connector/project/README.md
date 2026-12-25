# E14 standalone project

A complete connector for a small notes product: one capability registry served as a local MCP server and as a hosted one, a launcher, and a plugin for Claude, Codex and ChatGPT. Install with `npm ci`, then run `npm test` and `npm start`.

- `npm start` saves and lists a note over stdio through the launcher, then over HTTP.
- `node src/stdio.mjs` is the local server. An MCP client starts it, with `NOTES_USER` in its environment or through the launcher.
- `npm run start:http` serves `http://127.0.0.1:8787/mcp`. Send `Authorization: Bearer ana-token`.

| File | What it holds |
| --- | --- |
| `src/notes.mjs` | The four capabilities, their errors, and the options both transports share |
| `src/stdio.mjs` | The local server. The caller is the person in `NOTES_USER` |
| `src/server.mjs` | The hosted server, with sign-in prompts and the protected resource metadata |
| `src/test-identity.mjs` | Public test tokens and grants. It refuses to run in production |
| `launcher/launch.mjs` | Reads a credential from the computer's secret store and starts the local server |
| `plugin/` | Manifests, the skill and the logo |

Replace the in-memory notes, the test identity, and every `example.com` address before you use it. The project has no authorization server: the [connector guide](https://github.com/uppercut-labs/agent-native/blob/main/docs/connectors.md) says what yours needs.
