# Ship a connector

A connector is your MCP server plus what a person needs to add it to Claude, ChatGPT, Codex or another client: a sign-in, a plugin with instructions, and a logo. Agent Native serves the tools. This guide covers the rest, and [E14](https://github.com/uppercut-labs/agent-native/blob/main/examples/e14-mcp-connector/project/README.md) is a complete project to copy.

Client requirements below were checked on December 17, 2026. They change, so follow the links before you submit anything.

## Local or hosted

| | Local, over stdio | Hosted, over HTTP |
| --- | --- | --- |
| Use it when | The tools act on this computer, or each person already has your CLI | People add it by URL, in a browser or on a phone |
| Works in | Claude Code, Codex, Cursor, Antigravity | Those, plus claude.ai and ChatGPT |
| Who the caller is | The person who runs the process | Whoever the token belongs to |
| Adapter | [`serveMcpStdio`](mcp-stdio.md) | [`createMcpHandler`](mcp.md) |

Serve both from one registry and one set of shared options, so that names, titles, hints and errors match:

<!-- source:examples/e14-mcp-connector/project/src/notes.mjs#shared-options -->
~~~js
export const sharedOptions = {
  serverInfo: { name: 'notes', title: 'Notes', version: '1.0.0' },
  instructions:
    'Notes keeps short dated notes for the signed-in person. Read with list_notes and get_note. Change things only with create_note and delete_note.',
  toolName: ({ identity }) => identity.name.replaceAll('-', '_'),
  surfaceExposure: { mcp: { destructive: ['notes:delete-note@1'] } },
};
~~~

[View tested source](https://github.com/uppercut-labs/agent-native/blob/main/examples/e14-mcp-connector/project/src/notes.mjs#L68)
<!-- /source -->

## Write tools an agent can use

- Give each capability a `title` and a description that says when to use it and what to call first.
- Put the sentence that says what your server is for at the start of `instructions`. ChatGPT keeps only the first 512 characters.
- Set `risk` honestly. It becomes the read-only and destructive hints that clients use to ask for confirmation.
- Throw a [`CapabilityError`](capabilities-and-bindings.md#errors-for-the-caller) that says what to do next, such as "Call list_notes for the current ids."

## Sign-in for a hosted connector

Agent Native checks tokens and grants. You supply the authorization server, or use a provider that supports what the clients need:

- A 401 with `WWW-Authenticate` for a request without a token, which `bearerAuth` sends. Claude does not start sign-in from a 200 response.
- Protected resource metadata at `/.well-known/oauth-protected-resource/mcp`, where the ending is your server's path, naming the authorization server and your scopes. E14 serves it.
- Authorization code with PKCE (S256), and tokens bound to your `/mcp` address through the `resource` parameter.
- A way for clients to register themselves. Support both Client ID Metadata Documents and Dynamic Client Registration: the 2026-07-28 specification prefers the first, and clients still fall back to the second.
- [`signInPrompts`](mcp.md#sign-in-prompts-from-a-tool-call), so that ChatGPT can ask for access when a tool needs it.

When an account behind your server expires, such as the person's GitHub sign-in, return your own error for it. A sign-in challenge would send the person to reconnect your server, which does not fix the other account.

Vendor pages: [Claude](https://claude.com/docs/connectors/building/authentication.md), [ChatGPT](https://developers.openai.com/apps-sdk/build/auth), [MCP specification](https://modelcontextprotocol.io/specification/2026-07-28/).

## Keep keys out of client configs

Point every local client at one launcher. It reads the credential from the computer's own secret store, puts it in the server's environment and starts the server, so no config file, plugin or command line holds a key. E14's `launcher/launch.mjs` does this and never prints the secret.

~~~sh
claude mcp add --scope user notes -- node /path/to/launcher/launch.mjs
codex mcp add notes -- node /path/to/launcher/launch.mjs
~~~

Antigravity takes the same command in `~/.gemini/config/mcp_config.json`, under `mcpServers`.

Give slow tools room. Codex stops a call after 60 seconds unless `tool_timeout_sec` is higher for that server.

## Package a plugin

A plugin bundles the connector's address with a skill that says when to use each tool. E14's `plugin/` folder has one that Claude and Codex both read:

| File | For |
| --- | --- |
| `.claude-plugin/plugin.json` | Claude: name, version and skills |
| `.codex-plugin/plugin.json` | Codex and ChatGPT: the same, with the display name, links and logo |
| `.mcp.json` | The hosted address. Never a key |
| `skills/notes/SKILL.md` | When to use each tool, and in what order |
| `assets/logo.png` | A 512 x 512 PNG of at most 10,240 bytes |

- Leave `.mcp.json` out when each computer runs the local server. The plugin would otherwise force one launcher on every machine.
- Raise `version` with each change. Clients see no update without it.
- OpenAI's page allows larger logos, but people report that its form refuses files over 10,240 bytes.

Run `claude plugin validate ./plugin`, then try it with `claude --plugin-dir ./plugin`. See [Claude plugins](https://claude.com/docs/plugins/build.md) and [ChatGPT submission](https://developers.openai.com/apps-sdk/deploy/submission).

## Check it before you hand it over

1. Call every tool through the official SDK client, over each transport, with a 2025 and a 2026-07-28 client. E14's tests do this.
2. Read the tool list with a client you did not write: `npx @modelcontextprotocol/inspector --cli <url or command> --method tools/list`.
3. Sign in as two people and confirm that neither can reach the other's data.
4. Sign in with fewer scopes and confirm that the write tools ask for access and change nothing.
5. Add the connector in claude.ai and in ChatGPT, then run one read and one write. The earlier steps do not prove this one.
