# Security model

Security fixes ship for the latest 1.x minor release. 0.1.x releases are no longer supported; upgrade with [upgrading from 0.1.x](docs/upgrading-to-1.0.md). To report a vulnerability privately, use the **Report a vulnerability** button on the [repository Security Advisories page](https://github.com/uppercut-labs/agent-native/security/advisories). GitHub private vulnerability reporting was enabled and verified on 2026-10-03. Maintainers will triage reports privately before any coordinated disclosure; no response-time promise is made. Please do not post credentials or exploit details in public issues.

## Identity and permission boundaries

- Remote MCP authentication uses the official SDK bearer gate and an application-supplied token verifier. The application maps verifier-owned claims to a trusted principal and verifies issuer, audience, expiry and scopes. Request headers and MCP client metadata are not trusted principal sources.
- Public reads need no grant database. Protected calls require current token scopes and a matching durable grant bound to issuer, subject, client, tenant, application, audience and policy revision. Each invocation checks expiry and revocation through the configured store.
- The application must enforce record ownership and tenant boundaries through `authorizeResource` before every protected call, including reads. Tool annotations and discovery visibility are not authorization controls.
- Browser, CLI and remote MCP credentials stay in their own host boundaries. Do not place server credentials or private capability schemas in a browser bundle or public static manifest.

## Deployment responsibilities

Use a real identity provider, durable grant store, transport security, request limits, origin/CSRF controls where browser sessions apply, and a documented revocation consistency policy. The E07 fixture contains static test identities and a single-process JSON grant file; both reject production mode. Its next-lookup revocation behavior in sequential tests does not establish the latency of another store or a cached deployment.

A timeout, a lost connection or a cancelled call aborts the binding signal (over HTTP, clients on a 2025 protocol version cannot cancel a running call), but the binding must observe cancellation. A protected MCP write can finish after the caller receives a timeout; its error reports uncertain completion and the adapter does not retry. Check application state before retrying a mutation unless the application defines an idempotency contract. The generated HTTP route and remote CLI expose public reads only. Default init detection/planning and the E11 doctor fixture do not provision services or invoke mutation handlers; application-supplied doctor observers remain the host's responsibility. No automatic provider provisioning, OAuth server, token cryptography or cross-surface credential sharing ships here.

To test how an agent handles instructions planted in the content it reads, see [evaluate prompt injection](docs/security-evaluation.md). To test whether security rules written in a prompt hold, see [test security rules written in a prompt](docs/rule-evaluation.md).

See [permissions and discovery](docs/permissions-and-discovery.md) and [E07](examples/e07-playlist-permissions/README.md) for the scoped local evidence and limits.
