// Per-tool OAuth for hosts such as ChatGPT that ask the person to sign in from a tool result
// instead of an HTTP 401 or 403. A tool declares its scopes in `securitySchemes`, and a call without
// them returns an error whose `mcp/www_authenticate` holds the challenge.
import {
  type AuthInfo,
  bearerAuthChallengeResponse,
  type CallToolResult,
  getOAuthProtectedResourceMetadataUrl,
  OAuthError,
  OAuthErrorCode,
} from '@modelcontextprotocol/server';
import type { CapabilityDefinition } from './core/contracts.js';
import type { CapabilityRegistry } from './core/registry.js';

export type McpSecurityScheme =
  | { readonly type: 'noauth' }
  | { readonly type: 'oauth2'; readonly scopes: readonly string[] };

export type McpSignInPrompts = {
  /** What a listed tool declares. Without a definition, the tool is not a capability. */
  readonly schemes: (
    definition?: CapabilityDefinition<unknown, unknown>,
  ) => readonly McpSecurityScheme[];
  /** The answer to a call the caller's token does not cover, or undefined when it does. */
  readonly prompt: (
    definition: CapabilityDefinition<unknown, unknown>,
  ) => CallToolResult | undefined;
};

export type McpSignInOptions = {
  readonly expectedResource: URL;
  readonly requiredScopes?: readonly string[];
  readonly resourceMetadataUrl?: string;
};

export function createSignInPrompts(
  registry: CapabilityRegistry,
  options: McpSignInOptions,
  authInfo: AuthInfo | undefined,
  tokenRequired: boolean,
): McpSignInPrompts {
  const baseScopes: readonly string[] = options.requiredScopes ?? [];
  const withoutScopes: readonly McpSecurityScheme[] = tokenRequired
    ? [{ type: 'oauth2', scopes: baseScopes }]
    : [{ type: 'noauth' }];
  return {
    schemes: (definition?: CapabilityDefinition<unknown, unknown>): readonly McpSecurityScheme[] =>
      definition?.access.kind === 'protected'
        ? [{ type: 'oauth2', scopes: merge(baseScopes, definition.access.scopes) }]
        : withoutScopes,
    prompt: (definition: CapabilityDefinition<unknown, unknown>): CallToolResult | undefined => {
      if (definition.access.kind !== 'protected') return undefined;
      const held: readonly string[] = authInfo?.scopes ?? [];
      const needed: readonly string[] = definition.access.scopes;
      // With the scopes in the token, signing in again changes nothing: the grant is missing.
      if (needed.every((scope: string): boolean => held.includes(scope))) return undefined;
      // A new sign-in replaces the token, so ask again for what this one can already do here.
      const kept: readonly string[] = held.filter((scope: string): boolean =>
        registry.definitions.some(
          ({ access }: CapabilityDefinition<unknown, unknown>): boolean =>
            access.kind === 'protected' && access.scopes.includes(scope),
        ),
      );
      const message: string =
        authInfo === undefined
          ? 'Sign in to use this tool.'
          : 'This tool needs more access than the current sign-in has.';
      const challenge: string | null = bearerAuthChallengeResponse(
        new OAuthError(
          authInfo === undefined ? OAuthErrorCode.InvalidToken : OAuthErrorCode.InsufficientScope,
          message,
        ),
        {
          requiredScopes: [...merge(baseScopes, kept, needed)],
          resourceMetadataUrl:
            options.resourceMetadataUrl ??
            getOAuthProtectedResourceMetadataUrl(options.expectedResource),
        },
      ).headers.get('www-authenticate');
      if (challenge === null) return undefined;
      return {
        content: [{ type: 'text', text: message }],
        isError: true,
        _meta: { 'mcp/www_authenticate': [challenge] },
      };
    },
  };
}

function merge(...lists: readonly (readonly string[])[]): readonly string[] {
  return [...new Set(lists.flat())];
}
