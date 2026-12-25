// The hosted server: Streamable HTTP with OAuth bearer tokens.
import { serve } from '@hono/node-server';
import { createMcpHandler } from '@uppercut-labs/agent-native/mcp';
import { createNotesRegistry, READ_SCOPE, sharedOptions, WRITE_SCOPE } from './notes.mjs';
import { createTestIdentity } from './test-identity.mjs';

const METADATA_PATH = '/.well-known/oauth-protected-resource/mcp';

/** `identity` is your authorization server: it verifies tokens and keeps grants. */
export function createConnector({ origin, identity }) {
  const resource = new URL('/mcp', origin);
  const metadataUrl = new URL(METADATA_PATH, origin).toString();
  const mcp = createMcpHandler(createNotesRegistry(), {
    ...sharedOptions,
    bearerAuth: {
      verifier: identity.verifier(resource),
      expectedResource: resource,
      resourceMetadataUrl: metadataUrl,
      signInPrompts: true,
    },
    resolveTrustedPrincipal: (authInfo) => ({
      issuer: identity.issuer,
      subject: authInfo.extra.subject,
      clientId: authInfo.clientId,
      tenantId: 'personal',
      audience: resource.toString(),
      scopes: authInfo.scopes,
      expiresAt: authInfo.expiresAt,
    }),
    grantAuthorization: {
      applicationId: 'notes',
      audience: resource.toString(),
      policyRevision: '1',
      store: identity.grants,
      // A binding only ever reads and writes the notes of the caller it is given.
      authorizeResource: () => true,
    },
    discoverProtected: () => true,
  });
  return async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === '/mcp') return await mcp(request);
    if (pathname === METADATA_PATH && request.method === 'GET') {
      return Response.json({
        resource: resource.toString(),
        authorization_servers: [identity.issuer],
        scopes_supported: [READ_SCOPE, WRITE_SCOPE],
        bearer_methods_supported: ['header'],
      });
    }
    return new Response('Not found', { status: 404 });
  };
}

/** Listens on a loopback port and closes with `close()`. */
export async function startConnector({ port = 0 } = {}) {
  let connector;
  let server;
  const origin = await new Promise((resolve) => {
    server = serve(
      { fetch: (request) => connector(request), hostname: '127.0.0.1', port },
      (address) => resolve(`http://127.0.0.1:${address.port}`),
    );
  });
  connector = createConnector({ origin, identity: createTestIdentity() });
  return { origin, close: () => new Promise((resolve) => server.close(resolve)) };
}

if (import.meta.main) {
  const { origin } = await startConnector({ port: Number(process.env.PORT ?? 8787) });
  process.stderr.write(`notes: ${origin}/mcp\n`);
}
