# Cursor harness evidence

Checked 2026-12-06 (America/Chicago). This records provider-free acceptance of the adapter
and a type comparison with one SDK release. No live Cursor agent was run, so it does not
establish behavior of any real account, model, local sandbox or cloud repository.

| Component | Tested value |
| --- | --- |
| Local Node | 24.22.3; package floor Node 22 |
| `@cursor/sdk` declarations | 1.5.5, compared structurally with the adapter's SDK subset |
| Authentication | Fixture key passed through the factory; no Cursor account used |
| Provider | Fake `@cursor/sdk` module in `test/fixtures/cursor-sdk-fake.mjs` |
| Result | Provider-free suite passes; see the repository check output |

The structural comparison assigned the real module namespace to the adapter's `CursorSdk`
type and the options the adapter builds to the SDK's `AgentOptions`, with strict
TypeScript. A deliberately wrong type failed the same comparison, so it can fail.

The provider-free suite covers the lifecycle (open, two turns, resume through a new adapter,
cancel, close twice), unsupported targets and features, startup failure against run
failure, a stream that ends without a terminal result, raw-field and API-key exclusion,
missing workspace and missing cloud configuration, mismatched agent ids and an offline run
of the opt-in proof script. Mutating the compiled adapter to forward a tool name, read the
key from the environment, skip the resume id check, skip the cancel guard or accept a
cloud workspace made the suite fail.

Fresh packed-consumer acceptance imports `/harness/cursor` without the optional SDK and
checks that opening a session reports the fixed installation guidance.

Pending live acceptance: one local two-turn run with resume, run with
`npm run proof:cursor -- --model MODEL` and a Cursor API key, plus a cloud run against a
disposable repository. Sources: the [Cursor SDK documentation](https://cursor.com/docs/api/sdk/typescript)
and the published `@cursor/sdk` 1.5.5 package declarations.
