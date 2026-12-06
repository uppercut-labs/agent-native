# Cursor harness evidence

Checked 2026-12-06 (America/Chicago). This records provider-free acceptance of the adapter,
a type comparison with one SDK release, and one live local run against a real Cursor account.
No cloud agent ran, so cloud behavior and the local sandbox on Windows are not established.

| Component | Tested value |
| --- | --- |
| Local Node | 24.22.3; package floor Node 22 |
| `@cursor/sdk` declarations | 1.5.5, compared structurally with the adapter's SDK subset |
| `@cursor/sdk` live runs | 1.5.5 with its `@cursor/sdk-darwin-arm64` package, installed outside the repository's lockfile |
| Platform of the live runs | Apple silicon macOS |
| Authentication | Fixture key in the provider-free suite; a real Cursor API key in the live runs |
| Provider | Fake `@cursor/sdk` module in `test/fixtures/cursor-sdk-fake.mjs`; the real SDK in the live runs |
| Result | Provider-free suite passes; see the repository check output |

## Live local proof

Run 2026-12-06, 4:25 PM America/Chicago, with
`npm run proof:cursor -- --model composer-2.5 --model-param fast=false`.

| Item | Result |
| --- | --- |
| Model | `composer-2.5`, standard variant (`fast=false`). Confirmed in `Cursor.models.list()`, where the default variant is `fast=true`, so the variant is passed explicitly. |
| Target and sandbox | Local, with the adapter default `local.sandbox: true` |
| Turn 1 | Created `proof.txt` containing `hello world`; file verified |
| Resume | Session closed, then resumed through a new adapter; the session reference was identical |
| Turn 2 | Changed the file to `hello Cursor`; file verified |
| Cleanup | Sessions closed and the disposable workspace removed |
| Duration | About 7 seconds for the whole command, including the TypeScript build |
| Usage snapshots | 18266 and 18706 tokens, one per turn |
| Agent and run ids | Captured by the adapter as opaque session and turn ids; deliberately not recorded here |

The first attempt passed, and the proof was run once.

## Sandbox on macOS

One further local run used the SDK with `sandboxOptions.enabled: true` and asked the agent to
write a file to a path outside its workspace. The write was refused with "operation not
permitted" and the file did not appear, so the default `local.sandbox: true` is enforced on
Apple silicon macOS when the SDK's macOS package is installed. Not checked: the same run with
that package missing, and any Windows host.

## Observed failures

Real values from the failing cases; none of them runs a model.

| Case | SDK behavior | Adapter reason |
| --- | --- | --- |
| Model id not in the account's list | `Agent.create` throws `ConfigurationError` with no `code`; the message lists the available models | `invalid-request` |
| Rejected API key | `Agent.create` throws `AuthenticationError`, `code` `error`, `status` 401, message "Invalid User API Key" | `authentication-required` |
| Cloud agent while the account has no prepaid balance | `Agent.create` succeeds; `agent.send` throws `ConfigurationError`, `code` `usage_limit_exceeded`, `status` 400, `isRetryable` false | Was `invalid-request`; now `provider-unavailable` with a usage-limit message |

A `RunResult` with status `error` and its `error.code` was not observed, because every failure
above is thrown before a run exists. The mapping for those codes is unchanged and still comes
from the SDK documentation.

## Provider-free acceptance

The structural comparison assigned the real module namespace to the adapter's `CursorSdk`
type and the options the adapter builds to the SDK's `AgentOptions`, with strict
TypeScript. A deliberately wrong type failed the same comparison, so it can fail.

The provider-free suite covers the lifecycle (open, two turns, resume through a new adapter,
cancel, close twice), unsupported targets and features, startup failure against run
failure, a stream that ends without a terminal result, raw-field and API-key exclusion,
missing workspace and missing cloud configuration, mismatched agent ids, model parameters
forwarded on create and resume, the usage-limit mapping and an offline run of the opt-in
proof script. Mutating the compiled adapter to forward a tool name, read the
key from the environment, skip the resume id check, skip the cancel guard or accept a
cloud workspace made the suite fail.

Fresh packed-consumer acceptance imports `/harness/cursor` without the optional SDK and
checks that opening a session reports the fixed installation guidance.

Pending live acceptance: a cloud run against a disposable repository, which needs a prepaid
Cursor balance. Sources: the [Cursor SDK documentation](https://cursor.com/docs/api/sdk/typescript)
and the published `@cursor/sdk` 1.5.5 package declarations.
