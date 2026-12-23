// Stands in for an authorization server on this computer. The tokens are public, so it refuses to
// start in production. Replace it with your own token verifier and a grant store that persists.
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { READ_SCOPE, WRITE_SCOPE } from './notes.mjs';

const people = new Map([
  ['ana-token', { subject: 'ana', scopes: [READ_SCOPE, WRITE_SCOPE] }],
  ['ben-token', { subject: 'ben', scopes: [READ_SCOPE, WRITE_SCOPE] }],
  ['ana-read-token', { subject: 'ana', scopes: [READ_SCOPE] }],
]);
const now = () => Math.floor(Date.now() / 1000);

export function createTestIdentity() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('The test identity has public tokens and cannot run in production.');
  }
  const revoked = new Set();
  return {
    issuer: 'https://sign-in.example.test',
    verifier: (resource) => ({
      async verifyAccessToken(token) {
        const person = people.get(token);
        if (person === undefined) {
          throw new OAuthError(OAuthErrorCode.InvalidToken, 'The token is unknown.');
        }
        return {
          token,
          clientId: 'notes-test-client',
          scopes: [...person.scopes],
          expiresAt: now() + 3600,
          resource,
          extra: { subject: person.subject },
        };
      },
    }),
    // Each person here agreed to both scopes. A real store records that answer when they give it.
    grants: {
      async find(query) {
        const grantId = `${query.subject}-notes`;
        return [
          {
            ...query,
            grantId,
            scopes: [READ_SCOPE, WRITE_SCOPE],
            issuedAt: now() - 1,
            expiresAt: now() + 3600,
            revokedAt: revoked.has(grantId) ? now() : null,
          },
        ];
      },
      async save() {
        throw new Error('The test identity issues no new grants.');
      },
      async revoke(grantId) {
        return !revoked.has(grantId) && revoked.add(grantId).has(grantId);
      },
    },
  };
}
