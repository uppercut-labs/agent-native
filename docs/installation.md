# Installing only the surfaces you use

To wrap a working site’s existing operation, follow [adopt an existing site](adopt-existing-site.md).

Agent Native `1.5.0` requires Node.js 22 or newer. Install the package and only the peers your application imports:

```sh
npm install @uppercut-labs/agent-native@1.5.0
```

The published 1.5.0 package leaves the `docs/evidence/` build notes out of the archive; they stay in the repository, where the guides link to them. 1.5.0 added [feedback from agents](feedback.md), and [security rule](rule-evaluation.md) and [prompt-injection](security-evaluation.md) evaluation. 1.4.0 added [MCP over stdio](mcp-stdio.md), 1.3.0 added the [Cursor harness adapter](harness-cursor.md), 1.2.0 added [UI subpaths](mcp-apps.md#interactive-ui-patterns-e13) and 1.1.0 added the [site-publication executable](site-publication.md) and `/publication` API. The `main` branch builds 1.5.0 (MCP over stdio merged in [PR #17](https://github.com/uppercut-labs/agent-native/pull/17)). Install from npm rather than a GitHub tag.

If you intentionally need the **older 1.0.1 release**, its public GitHub archive can be installed separately. In a disposable directory, download and verify both release files before installing that archive:

```sh
curl --fail --location --output uppercut-labs-agent-native-1.0.1.tgz \
  https://github.com/uppercut-labs/agent-native/releases/download/v1.0.1/uppercut-labs-agent-native-1.0.1.tgz
curl --fail --location --output uppercut-labs-agent-native-1.0.1.tgz.sha256 \
  https://github.com/uppercut-labs/agent-native/releases/download/v1.0.1/uppercut-labs-agent-native-1.0.1.tgz.sha256
shasum -a 256 -c uppercut-labs-agent-native-1.0.1.tgz.sha256
npm install ./uppercut-labs-agent-native-1.0.1.tgz
```

On Linux, `sha256sum -c` can replace `shasum -a 256 -c`. Stop if verification
fails. The checksum detects an altered download; it is not an npm provenance
attestation. Those **1.0.1** files are hosted with that older tagged public source. They do not contain the 1.1.0 publication feature.

There is no general `agent-native` or `agent-native init` executable. Applications call the capability APIs or expose their own CLI runner. Since 1.1.0 the package also ships the distinct `agent-native-site` command for explicitly reviewed public site content; see [site publication](site-publication.md). The repository examples independently install local tarballs so their checks stay tied to a source commit.

## First local capability

Add Zod for the schema adapter, then save the following as `quickstart.mjs` in your application:

```sh
npm install zod@4.6.7
```

```js
import { bindCapability, createCapabilityRegistry, defineCapability, executeCapability } from '@uppercut-labs/agent-native';
import { fromZod } from '@uppercut-labs/agent-native/schema/zod';
import * as z from 'zod';

const greet = defineCapability({
  identity: { namespace: 'demo', name: 'greet', majorVersion: 1 },
  description: 'Greet one person.',
  input: fromZod(z.object({ name: z.string().min(1) })),
  output: fromZod(z.object({ message: z.string() })),
  risk: 'read',
  access: { kind: 'public' },
});
const registry = createCapabilityRegistry(
  [greet],
  [bindCapability(greet, {
    id: 'local-greet',
    targets: ['local'],
    execute: async ({ name }) => ({ message: 'Hello, ' + name + '!' }),
  })],
);
const result = await executeCapability(registry, {
  identity: greet.identity,
  runtime: 'local',
  input: { name: 'World' },
  caller: { kind: 'anonymous' },
  authorization: { authorize: ({ access, risk }) => access.kind === 'public' && risk === 'read' },
});
if (result.kind !== 'success') throw new Error(result.reason);
console.log(result.value);
```

Run `node quickstart.mjs`; it prints `{ message: 'Hello, World!' }`. Every invocation supplies an authorization port, including public reads.

The root, contracts, composition, registry, executor, browser, HTTP, CLI and init subpaths need no runtime dependency from the package. Optional integrations are explicit:

| Imported subpath | Install alongside Agent Native |
| --- | --- |
| harness | No runtime dependency; neutral contracts only |
| harness/mcp-bridge | Node 22+ built-ins; no MCP SDK dependency |
| harness/codex | Node 22+ and an installed Codex CLI with ChatGPT sign-in; no provider SDK dependency |
| harness/cursor | Node 22+ and @cursor/sdk (>=1.5.5 <2.0.0); the application passes its Cursor API key to the factory |
| schema/zod | zod 4.6.x (4.6.7 or later patch; earlier patches have [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)) |
| mcp or next | @modelcontextprotocol/server 2.x from 2.3.0 (tested with 2.3.0 and 2.6.0) |
| mcp/stdio | Node 22+ and @modelcontextprotocol/server 2.x from 2.3.0 |
| feedback | none |
| feedback/mcp | zod, and the MCP SDK your server already uses |
| mcp-apps | @modelcontextprotocol/server 2.x from 2.3.0 and @modelcontextprotocol/ext-apps 2.x from 2.0.3 (tested with 2.0.3 and 2.2.0) |
| astro | astro in the documented supported range |

The package does not install optional peers automatically. Application-owned routes, client libraries, framework adapters and deployment hosts remain separate. For example, the Astro on-demand fixture also installs @astrojs/node; the Next fixture installs Next and React. The browser-only E06 fixture installs Zod for its own schema and has no MCP server dependency.

Run npm run check:portability from this repository to build, pack, install in a fresh core/browser consumer, verify that optional adapters are absent, and smoke-test the application-owned CLI adapter. See the [UAN-022 measured evidence](https://github.com/uppercut-labs/agent-native/blob/main/docs/evidence/UAN-022-package-portability.md) for the environment, sizes and Worker fixture result.

## Check a fresh consumer

Use Node.js 22 or newer. From the repository root, run `npm ci` followed by
`npm run check:portability`. The check packs the current source, installs
a core/browser consumer without optional peers, verifies imports and the packed
CLI, and checks every declared export in the tarball. A missing
`@modelcontextprotocol/server` error from `/mcp` means the application needs
that peer; install it only for that server integration. The independent repository examples continue to use local tarballs.
