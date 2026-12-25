import {
  type AuthInfo,
  type CallToolResult,
  createMcpHandler as createOfficialMcpHandler,
  fromJsonSchema,
  type Implementation,
  type JsonSchemaType,
  type McpRequestContext,
  McpServer,
  type OAuthTokenVerifier,
  requireBearerAuth,
  type ServerContext,
  type Tool,
  type StandardSchemaWithJSON,
  type ToolAnnotations,
} from '@modelcontextprotocol/server';
import {
  createGrantAuthorization,
  executionCallerForPrincipal,
  type GrantAuthorizationOptions,
  hasGrantForScopes,
  type TrustedPrincipal,
} from './auth.js';
import { assertNever } from './core/assert-never.js';
import type { CapabilityError } from './core/capability-error.js';
import { capabilitySurfaceNames, createCapabilitySurfaceMap } from './core/composition.js';
import {
  type CapabilityDefinition,
  type CapabilityRisk,
  canonicalCapabilityId,
} from './core/contracts.js';
import type { DiagnosticObservation } from './core/diagnostics.js';
import type {
  AuthorizationPort,
  AuthorizationRequest,
  ExecutionCaller,
  ExecutionFailure,
  ExecutionFailureKind,
  ExecutionResult,
} from './core/executor.js';
import { executeCapability } from './core/executor.js';
import type { CapabilityBinding, CapabilityRegistry } from './core/registry.js';
import {
  type CapabilitySurfaceExposure,
  evaluateCapabilityDiscovery,
  type DiscoveryDecision,
  isDestructiveCapabilityExposed,
} from './discovery.js';
import { createFeedback, type Feedback, type FeedbackOptions } from './feedback.js';
import {
  createSignInPrompts,
  type McpSecurityScheme,
  type McpSignInPrompts,
} from './mcp-sign-in.js';
import { PACKAGE_VERSION } from './package-version.js';

const DEFAULT_ENDPOINT: '/mcp' = '/mcp';
const DEFAULT_MAX_REQUEST_BYTES: number = 32 * 1024;
const MAX_REQUEST_BYTES: number = 1024 * 1024;
const DEFAULT_DEADLINE_MS: number = 10_000;
const MAX_DEADLINE_MS: number = 300_000;
// MCP 2025-11-25 tool names: 1 to 128 characters of ASCII letters, digits, underscore, hyphen and dot.
const TOOL_NAME_PATTERN: RegExp = /^[A-Za-z0-9_.-]{1,128}$/;
// A remote handler serves many people, so it may send more feedback than a local server.
const REMOTE_FEEDBACK_PER_HOUR: number = 60;

/**
 * Why a tool call returned an error. Executor reasons come from the shared executor;
 * the others are adapter outcomes. No input, output, credential or exception text is included.
 */
export type McpToolFailureReason =
  | ExecutionFailureKind
  | 'cancelled'
  | 'context-unavailable'
  | 'not-exposed'
  | 'result-not-serializable'
  | 'adapter-error';

export type McpToolFailure = {
  readonly capabilityId: string;
  readonly toolName: string;
  readonly reason: McpToolFailureReason;
  /** The code of the `CapabilityError` the binding threw. */
  readonly errorCode?: string;
  readonly observation?: DiagnosticObservation;
};

export type McpExecutionContext = {
  readonly caller: ExecutionCaller;
  readonly authorization: AuthorizationPort;
};

/** The name and version a client sees in the server's initialize or discover result. */
export type McpServerInfo = {
  readonly name: string;
  /** The name shown to people. Clients fall back to `name`. */
  readonly title?: string;
  readonly version: string;
};

export type McpAdapterOptions = {
  readonly endpoint?: string;
  // Defaults to { name: 'uppercut-agent-native', version: <package version> }.
  readonly serverInfo?: McpServerInfo;
  // Usage guidance returned to the client with the server's identity.
  readonly instructions?: string;
  // Adds a send_feedback tool that posts to the application's own feedback service. It is not a
  // capability: every client that can list tools sees it, and grants do not apply to it.
  // Pass a `createFeedback` result made with `callers: 'many'` when the handler is built for each
  // request, so that limits and seen names outlive it.
  readonly feedback?: FeedbackOptions | Feedback;
  readonly surfaceExposure?: CapabilitySurfaceExposure;
  readonly maxRequestBytes?: number;
  readonly deadlineMs?: number;
  readonly canDiscover?: (
    definition: CapabilityDefinition<unknown, unknown>,
    request: Request,
  ) => boolean | Promise<boolean>;
  readonly discoverProtected?: (
    definition: CapabilityDefinition<unknown, unknown>,
    request: Request,
    authInfo: AuthInfo,
  ) => boolean | Promise<boolean>;
  readonly bearerAuth?: {
    readonly verifier: OAuthTokenVerifier;
    readonly expectedResource: URL;
    readonly requiredScopes?: readonly string[];
    readonly resourceMetadataUrl?: string;
    // Answer requests without an Authorization header with the SDK's 401 challenge. Defaults to
    // true when no capability is a public read, so hosts are prompted to authenticate instead of
    // receiving an empty tool list.
    readonly required?: boolean;
    /**
     * For hosts that ask for sign-in from a tool result, such as ChatGPT. Listed tools declare
     * their scopes in `securitySchemes`, and calling a protected tool that the token's scopes do
     * not cover returns a `mcp/www_authenticate` challenge. That confirms to a caller who knows
     * the tool's name that it exists; it is still not listed and does not run.
     */
    readonly signInPrompts?: boolean;
  };
  // Operator hook for tool calls that end in an error. It runs after the response is decided;
  // a throwing or rejecting hook is ignored.
  readonly onToolFailure?: (failure: McpToolFailure) => void | Promise<void>;
  // Overrides the default collision-free tool name. Names must be unique and match MCP's name rules.
  readonly toolName?: (definition: CapabilityDefinition<unknown, unknown>) => string;
  // AuthInfo comes from the SDK verifier; issuer/subject/tenant must be supplied by that
  // verifier's trusted metadata, never inferred from request headers or MCP clientInfo.
  readonly resolveTrustedPrincipal?: (
    authInfo: AuthInfo,
  ) => TrustedPrincipal | null | Promise<TrustedPrincipal | null>;
  readonly grantAuthorization?: Omit<GrantAuthorizationOptions, 'principal'>;
  readonly resolveExecutionContext?: (
    request: Request,
    authInfo?: AuthInfo,
  ) => McpExecutionContext | Promise<McpExecutionContext>;
};

export type McpAppResourceDefinition = {
  readonly capabilityId: string;
  readonly uri: string;
  readonly name: string;
  readonly html: string;
};

export type McpToolHandler = (input: unknown, context: ServerContext) => Promise<CallToolResult>;

export interface McpAppRegistration {
  readonly resources: readonly McpAppResourceDefinition[];
  readonly registerTool: (
    server: McpServer,
    name: string,
    config: {
      readonly title?: string;
      readonly description: string;
      readonly inputSchema: ReturnType<typeof sdkSchema>;
      readonly outputSchema: ReturnType<typeof sdkSchema>;
      readonly annotations: ToolAnnotations;
    },
    handler: McpToolHandler,
    resourceUri: string,
  ) => void;
  readonly registerResources: (
    server: McpServer,
    resources: readonly McpAppResourceDefinition[],
  ) => void;
}

function validateEndpoint(value: string = DEFAULT_ENDPOINT): string {
  if (
    !value.startsWith('/') ||
    value === '/' ||
    value.includes('?') ||
    value.includes('#') ||
    value.includes('\\') ||
    value.includes('//') ||
    value.split('/').some((part: string): boolean => part === '.' || part === '..') ||
    !value
      .slice(1)
      .split('/')
      .every((segment: string): boolean =>
        Array.from(segment).every((character: string): boolean =>
          /[A-Za-z0-9._~-]/.test(character),
        ),
      )
  ) {
    throw new TypeError(
      'endpoint must be an absolute URL path without query or traversal segments',
    );
  }
  return value;
}

type McpToolConfig = {
  title?: string;
  description: string;
  inputSchema: StandardSchemaWithJSON<unknown, unknown>;
  outputSchema: StandardSchemaWithJSON<unknown, unknown>;
  annotations: { idempotentHint?: boolean; readOnlyHint: boolean; destructiveHint: boolean };
};

type McpAdapterConfig = {
  readonly endpoint: string;
  readonly maxRequestBytes: number;
  readonly deadlineMs: number;
};

/**
 * What the shared tool builder needs from a transport. Tool names, schemas, deadlines, the
 * call-time exposure check, failure reporting and execution are the same on every transport;
 * only discovery and the execution context depend on how the client connected.
 */
export type McpProjection = {
  readonly deadlineMs: number;
  readonly toolNames: ReadonlyMap<string, string>;
  readonly serverInfo: McpServerInfo;
  readonly instructions?: string;
  readonly feedback?: Feedback;
  readonly surfaceExposure?: CapabilitySurfaceExposure;
  readonly onToolFailure?: (failure: McpToolFailure) => void | Promise<void>;
};

export type McpConnectionPolicy = {
  // Decides whether one exposed definition is listed. Destructive exposure is checked first.
  readonly discover: (definition: CapabilityDefinition<unknown, unknown>) => Promise<boolean>;
  // Resolves the caller and authorization for one tool call. A rejection makes the call fail
  // as context-unavailable.
  readonly resolveExecutionContext: () => Promise<McpExecutionContext>;
  readonly signIn?: McpSignInPrompts;
};

type ToolTextContent = { type: 'text'; text: string };

type ToolErrorResult = {
  content: ToolTextContent[];
  structuredContent?: { error: Record<string, unknown> };
  isError: boolean;
};

type ToolSuccessResult = {
  content: ToolTextContent[];
  structuredContent: { result: unknown };
};

type TimeoutOutcome = { readonly kind: 'timeout' };

type UnavailableOutcome = { readonly kind: 'unavailable' };

type CompleteOutcome = { readonly kind: 'complete'; readonly result: ExecutionResult };

type OperationOutcome = UnavailableOutcome | CompleteOutcome;

function validateOptions(options: McpAdapterOptions): McpAdapterConfig {
  const endpoint: string = validateEndpoint(options.endpoint);
  const maxRequestBytes: number = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  if (
    !Number.isSafeInteger(maxRequestBytes) ||
    maxRequestBytes < 1 ||
    maxRequestBytes > MAX_REQUEST_BYTES
  ) {
    throw new RangeError('maxRequestBytes must be between 1 and 1048576');
  }
  const deadlineMs: number = validateDeadline(options.deadlineMs);
  if (
    (options.resolveTrustedPrincipal !== undefined || options.grantAuthorization !== undefined) &&
    options.bearerAuth === undefined
  ) {
    throw new TypeError('trusted principal resolution requires the official bearer auth gate');
  }
  if (
    (options.resolveTrustedPrincipal === undefined) !==
    (options.grantAuthorization === undefined)
  ) {
    throw new TypeError(
      'trusted principal resolution and grant authorization must be configured together',
    );
  }
  if (
    options.discoverProtected !== undefined &&
    (options.bearerAuth === undefined ||
      options.resolveTrustedPrincipal === undefined ||
      options.grantAuthorization === undefined)
  ) {
    throw new TypeError('protected discovery requires verified principals and grant authorization');
  }
  if (
    options.resolveExecutionContext !== undefined &&
    (options.resolveTrustedPrincipal !== undefined || options.grantAuthorization !== undefined)
  ) {
    throw new TypeError('custom execution context cannot be combined with grant authorization');
  }
  return { endpoint, maxRequestBytes, deadlineMs };
}

export function validateDeadline(deadlineMs: number = DEFAULT_DEADLINE_MS): number {
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > MAX_DEADLINE_MS) {
    throw new RangeError('deadlineMs must be between 1 and 300000');
  }
  return deadlineMs;
}

export function validateServerIdentity(
  serverInfo: McpServerInfo | undefined,
  instructions: string | undefined,
): Pick<McpProjection, 'serverInfo' | 'instructions'> {
  if (
    serverInfo !== undefined &&
    (typeof serverInfo.name !== 'string' ||
      serverInfo.name.trim() === '' ||
      typeof serverInfo.version !== 'string' ||
      serverInfo.version.trim() === '')
  ) {
    throw new TypeError('serverInfo needs a non-empty name and version');
  }
  if (
    serverInfo?.title !== undefined &&
    (typeof serverInfo.title !== 'string' || serverInfo.title.trim() === '')
  ) {
    throw new TypeError('serverInfo.title must be a non-empty string');
  }
  if (instructions !== undefined && typeof instructions !== 'string') {
    throw new TypeError('instructions must be a string');
  }
  return {
    serverInfo:
      serverInfo === undefined
        ? { name: 'uppercut-agent-native', version: PACKAGE_VERSION }
        : {
            name: serverInfo.name,
            ...(serverInfo.title === undefined ? {} : { title: serverInfo.title }),
            version: serverInfo.version,
          },
    ...(instructions === undefined ? {} : { instructions }),
  };
}

export function isPublicRead(definition: CapabilityDefinition<unknown, unknown>): boolean {
  return definition.risk === 'read' && definition.access.kind === 'public';
}

export function serverBindingsFor(
  registry: CapabilityRegistry,
  definition: CapabilityDefinition<unknown, unknown>,
): readonly CapabilityBinding[] {
  return registry.bindings.filter(
    (binding: CapabilityBinding): boolean =>
      binding.capabilityId === canonicalCapabilityId(definition.identity) &&
      binding.targets.includes('server'),
  );
}

export function resolveToolNames(
  registry: CapabilityRegistry,
  options: Pick<McpAdapterOptions, 'toolName'>,
): ReadonlyMap<string, string> {
  const names: Map<string, string> = new Map();
  const used: Set<string> = new Set();
  for (const definition of registry.definitions) {
    const name: string =
      options.toolName === undefined
        ? mcpToolName(definition.identity)
        : options.toolName(definition);
    if (typeof name !== 'string' || !TOOL_NAME_PATTERN.test(name)) {
      throw new TypeError('toolName must return 1 to 128 characters of A-Z, a-z, 0-9, _, - or .');
    }
    if (used.has(name)) throw new TypeError('toolName must return a unique name per capability');
    used.add(name);
    names.set(canonicalCapabilityId(definition.identity), name);
  }
  return names;
}

function isFeedback(value: FeedbackOptions | Feedback): value is Feedback {
  return 'observe' in value;
}

// A remote handler answers different people, so nothing one of them did may show to another.
function remoteFeedback(
  options: FeedbackOptions | Feedback | undefined,
): FeedbackOptions | Feedback | undefined {
  if (options === undefined) return undefined;
  if (!isFeedback(options)) {
    return { maxPerHour: REMOTE_FEEDBACK_PER_HOUR, ...options, callers: 'many' };
  }
  if (options.callers !== 'many') {
    throw new TypeError("feedback for a remote handler must be created with callers: 'many'");
  }
  return options;
}

/** Creates one feedback instance for a handler and adds its sentence to the instructions. */
export function resolveFeedback(
  options: FeedbackOptions | Feedback | undefined,
  toolNames: ReadonlyMap<string, string>,
  instructions: string | undefined,
): Pick<McpProjection, 'feedback' | 'instructions'> {
  if (options === undefined) return {};
  const names: readonly string[] = [...toolNames.values()];
  // The registry's names stay out of it: discovery may hide some of them from a caller. Each
  // connection passes the names it lists.
  const feedback: Feedback = isFeedback(options) ? options : createFeedback(options);
  for (const tool of feedback.tools) {
    if (names.includes(tool.name)) {
      throw new TypeError(`feedback adds ${tool.name}, and a capability already uses that name`);
    }
  }
  if (feedback.instruction === '') return { feedback };
  return {
    feedback,
    instructions:
      instructions === undefined || instructions.trim() === ''
        ? feedback.instruction
        : `${instructions.trimEnd()} ${feedback.instruction}`,
  };
}

// The verified person behind a call. Everybody else counts as anonymous.
function feedbackCaller({ caller }: McpExecutionContext): string | undefined {
  return caller.kind === 'authenticated' ? caller.subject : undefined;
}

// Failures that are the server's to fix. Bad input, denied access and hidden tools are not.
function isUnexpectedFailure(reason: McpToolFailureReason): boolean {
  return (
    reason === 'handler-failed' ||
    reason === 'invalid-output' ||
    reason === 'result-not-serializable' ||
    reason === 'adapter-error'
  );
}

function reportFailure(projection: McpProjection, failure: McpToolFailure): void {
  if (projection.onToolFailure === undefined) return;
  try {
    const pending: void | Promise<void> = projection.onToolFailure(Object.freeze(failure));
    if (pending instanceof Promise) pending.catch((): void => undefined);
  } catch {
    // The hook is diagnostic only; it must not change the tool result.
  }
}

export function mcpToolName(identity: CapabilityDefinition<unknown, unknown>['identity']): string {
  return capabilitySurfaceNames(identity).mcp;
}

function sdkSchema(
  schema: Readonly<Record<string, unknown>>,
): StandardSchemaWithJSON<unknown, unknown> {
  // The Workerd validator annotates nested schemas, so give the SDK its own mutable JSON copy.
  return fromJsonSchema(JSON.parse(JSON.stringify(schema)) as JsonSchemaType);
}

function resultSchema(schema: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return {
    type: 'object',
    properties: { result: schema },
    required: ['result'],
    additionalProperties: false,
  };
}

function toolError(message: string): ToolErrorResult {
  return {
    content: [{ type: 'text' as const, text: message }],
    isError: true,
  };
}

// What the binding chose to tell its caller. An error result is exempt from the output schema.
function declaredToolError(error: CapabilityError): ToolErrorResult {
  return {
    ...toolError(`${error.code}: ${error.message}`),
    structuredContent: {
      error: { code: error.code, message: error.message, ...error.details },
    },
  };
}

// What a declared error can say about a person. Its code stays usable in feedback reports.
function errorText({ error }: ExecutionFailure): unknown {
  return error === undefined ? undefined : [error.message, error.details];
}

function deadlineToolError(risk: CapabilityRisk): ToolErrorResult {
  return toolError(
    risk === 'read'
      ? 'Capability execution exceeded its deadline.'
      : 'Capability execution exceeded its deadline; the write may have completed. Do not retry without checking its state.',
  );
}

function executorError(reason: ExecutionFailureKind): string {
  switch (reason) {
    case 'capability-missing':
    case 'invalid-identity':
    case 'unauthorized':
      return 'Capability not found.';
    case 'invalid-input':
      return 'Capability input is invalid.';
    case 'binding-unavailable':
    case 'binding-ambiguous':
    case 'authorization-error':
    case 'invalid-output':
    case 'handler-failed':
    case 'deadline-exceeded':
      return 'Capability execution is unavailable.';
    default:
      return assertNever(reason);
  }
}

function failureToolError(
  { reason, error }: ExecutionFailure,
  risk: CapabilityRisk,
): ToolErrorResult {
  if (error !== undefined) return declaredToolError(error);
  return reason === 'deadline-exceeded'
    ? deadlineToolError(risk)
    : toolError(executorError(reason));
}

function defaultContext(): McpExecutionContext {
  return {
    caller: { kind: 'anonymous' },
    authorization: {
      authorize: (request: AuthorizationRequest): boolean =>
        request.risk === 'read' && request.access.kind === 'public',
    },
  };
}

function httpConnectionPolicy(
  requestInfo: Request,
  authInfo: AuthInfo | undefined,
  options: McpAdapterOptions,
  signIn: McpSignInPrompts | undefined,
): McpConnectionPolicy {
  const resolvePrincipal = async (): Promise<TrustedPrincipal | null> =>
    authInfo === undefined || options.resolveTrustedPrincipal === undefined
      ? null
      : await options.resolveTrustedPrincipal(authInfo);
  return {
    ...(signIn === undefined ? {} : { signIn }),
    discover: async (candidate: CapabilityDefinition<unknown, unknown>): Promise<boolean> => {
      if (isPublicRead(candidate)) {
        return (await options.canDiscover?.(candidate, requestInfo)) ?? true;
      }
      const auth: Omit<GrantAuthorizationOptions, 'principal'> | undefined =
        options.grantAuthorization;
      const principal: TrustedPrincipal | null = await resolvePrincipal();
      if (
        principal === null ||
        authInfo === undefined ||
        auth === undefined ||
        auth.store === undefined ||
        candidate.access.kind !== 'protected'
      )
        return false;
      const hasGrant: boolean = await hasGrantForScopes({
        principal,
        applicationId: auth.applicationId,
        audience: auth.audience,
        policyRevision: auth.policyRevision,
        store: auth.store,
        requiredScopes: candidate.access.scopes,
        ...(auth.now === undefined ? {} : { now: auth.now }),
      });
      if (!hasGrant || options.discoverProtected === undefined) return false;
      return await options.discoverProtected(candidate, requestInfo, authInfo);
    },
    resolveExecutionContext: async (): Promise<McpExecutionContext> => {
      if (options.resolveExecutionContext !== undefined) {
        return await options.resolveExecutionContext(requestInfo, authInfo);
      }
      const principal: TrustedPrincipal | null = await resolvePrincipal();
      return {
        caller: principal === null ? { kind: 'anonymous' } : executionCallerForPrincipal(principal),
        authorization:
          options.grantAuthorization === undefined
            ? defaultContext().authorization
            : createGrantAuthorization({
                ...options.grantAuthorization,
                principal,
              }),
      };
    },
  };
}

/**
 * Builds one MCP server instance whose tools are the registry's discoverable definitions. Every
 * transport uses this builder; the policy carries what depends on the connection.
 */
export async function buildMcpServer(
  registry: CapabilityRegistry,
  projection: McpProjection,
  policy: McpConnectionPolicy | undefined,
  appRegistration?: McpAppRegistration,
): Promise<McpServer> {
  // Declare tools even when discovery hides every definition, so tools/list answers with an
  // empty list instead of method-not-found.
  const server: McpServer = new McpServer(
    { ...projection.serverInfo },
    {
      capabilities: { tools: { listChanged: true } },
      ...(projection.instructions === undefined ? {} : { instructions: projection.instructions }),
    },
  );
  if (policy === undefined) return server;
  const deadlineMs: number = projection.deadlineMs;
  let visibleAppResources: Map<string, McpAppResourceDefinition> = new Map();
  const visibleToolNames: string[] = [];
  const listedTools: Tool[] = [];

  for (const definition of registry.definitions) {
    const serverBindings: readonly CapabilityBinding[] = serverBindingsFor(registry, definition);
    if (serverBindings.length !== 1) continue;
    const discovery: DiscoveryDecision = await evaluateCapabilityDiscovery(
      definition,
      'mcp',
      projection.surfaceExposure,
      policy.discover,
    );
    const capabilityId: string = canonicalCapabilityId(definition.identity);
    const name: string = projection.toolNames.get(capabilityId) ?? mcpToolName(definition.identity);
    if (!discovery.visible) {
      const prompt: CallToolResult | undefined =
        discovery.reason === 'surface-not-exposed' ? undefined : policy.signIn?.prompt(definition);
      if (prompt === undefined) continue;
      // Callable for its sign-in prompt only. It accepts any input, because an input error would
      // describe the hidden tool.
      server.registerTool(name, { inputSchema: sdkSchema({ type: 'object' }) }, () => {
        reportFailure(projection, { capabilityId, toolName: name, reason: 'unauthorized' });
        return prompt;
      });
      continue;
    }
    const failed = (
      reason: McpToolFailureReason,
      result: ToolErrorResult,
      observation?: DiagnosticObservation,
      error?: CapabilityError,
    ): ToolErrorResult => {
      reportFailure(projection, {
        capabilityId,
        toolName: name,
        reason,
        ...(error === undefined ? {} : { errorCode: error.code }),
        ...(observation === undefined ? {} : { observation }),
      });
      const feedback: Feedback | undefined = projection.feedback;
      if (feedback === undefined || error !== undefined || !isUnexpectedFailure(reason)) {
        return result;
      }
      const client: Implementation | undefined = server.server.getClientVersion();
      feedback
        .reportFailure({ tool: name, code: reason, ...(client === undefined ? {} : { client }) })
        .catch((): void => undefined);
      if (feedback.hint === '') return result;
      return {
        ...result,
        content: [...result.content, { type: 'text' as const, text: feedback.hint }],
      };
    };
    const inputSchema: StandardSchemaWithJSON<unknown, unknown> = sdkSchema(
      definition.input.toJSONSchema(),
    );
    const outputSchema: StandardSchemaWithJSON<unknown, unknown> = sdkSchema(
      resultSchema(definition.output.toJSONSchema()),
    );
    const toolConfig: McpToolConfig = {
      ...(definition.title === undefined ? {} : { title: definition.title }),
      description: `${definition.description} Returns the contract value under structuredContent.result.`,
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: definition.risk === 'read',
        destructiveHint: definition.risk === 'destructive',
        ...(definition.risk === 'read' ? { idempotentHint: true } : {}),
      },
    };
    const appResource: McpAppResourceDefinition | undefined = appRegistration?.resources.find(
      (resource: McpAppResourceDefinition): boolean =>
        resource.capabilityId === canonicalCapabilityId(definition.identity),
    );
    if (appResource !== undefined) visibleAppResources.set(appResource.uri, appResource);
    const toolHandler = async (
      input: unknown,
      context: ServerContext,
    ): Promise<ToolErrorResult | ToolSuccessResult> => {
      // Aborted when the client cancels the call or the connection ends. Nobody reads the result
      // then, so the operator hears of the cancellation, and of nothing the binding does next.
      const requestSignal: AbortSignal = context.mcpReq.signal;
      const fail = (...args: Parameters<typeof failed>): ToolErrorResult =>
        requestSignal.aborted ? args[1] : failed(...args);
      if (!isDestructiveCapabilityExposed(definition, 'mcp', projection.surfaceExposure)) {
        return fail('not-exposed', toolError('Capability not found.'));
      }
      let controller: AbortController = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout: Promise<TimeoutOutcome> = new Promise<TimeoutOutcome>(
        (resolve: (value: TimeoutOutcome) => void): void => {
          timer = setTimeout((): void => {
            controller.abort();
            resolve({ kind: 'timeout' });
          }, deadlineMs);
        },
      );
      const cancel = (): void => {
        clearTimeout(timer);
        controller.abort();
        reportFailure(projection, { capabilityId, toolName: name, reason: 'cancelled' });
      };
      if (requestSignal.aborted) cancel();
      else requestSignal.addEventListener('abort', cancel, { once: true });
      const operation: Promise<OperationOutcome> = (async (): Promise<OperationOutcome> => {
        let context: McpExecutionContext;
        try {
          context = await policy.resolveExecutionContext();
        } catch {
          return { kind: 'unavailable' as const };
        }
        projection.feedback?.observe(input, { caller: feedbackCaller(context) });
        const result: ExecutionResult = await executeCapability(registry, {
          identity: definition.identity,
          runtime: 'server',
          input,
          caller: context.caller,
          authorization: context.authorization,
          signal: controller.signal,
        });
        const shown: unknown = result.kind === 'success' ? result.value : errorText(result);
        if (shown !== undefined) {
          projection.feedback?.observe(shown, { caller: feedbackCaller(context) });
        }
        return { kind: 'complete' as const, result };
      })();

      try {
        const outcome: TimeoutOutcome | OperationOutcome = await Promise.race([operation, timeout]);
        if (outcome.kind === 'timeout')
          return fail('deadline-exceeded', deadlineToolError(definition.risk));
        if (outcome.kind === 'unavailable')
          return fail('context-unavailable', toolError('Capability execution is unavailable.'));
        if (outcome.result.kind === 'failure')
          return fail(
            outcome.result.reason,
            failureToolError(outcome.result, definition.risk),
            outcome.result.observation,
            outcome.result.error,
          );
        const value: unknown = outcome.result.value;
        let valueJson: string | undefined;
        try {
          if (typeof value === 'number' && !Number.isFinite(value))
            return fail(
              'result-not-serializable',
              toolError('Capability result could not be serialized.'),
            );
          valueJson = JSON.stringify(value);
        } catch {
          return fail(
            'result-not-serializable',
            toolError('Capability result could not be serialized.'),
          );
        }
        if (valueJson === undefined)
          return fail(
            'result-not-serializable',
            toolError('Capability result could not be serialized.'),
          );

        const structuredContent: { result: unknown } = { result: JSON.parse(valueJson) as unknown };
        const text: string = JSON.stringify(structuredContent);
        return {
          content: [{ type: 'text' as const, text }],
          structuredContent,
        };
      } catch {
        return fail('adapter-error', toolError('Capability execution is unavailable.'));
      } finally {
        clearTimeout(timer);
        requestSignal.removeEventListener('abort', cancel);
      }
    };
    visibleToolNames.push(name);
    if (policy.signIn !== undefined) {
      listedTools.push(
        listedTool(name, toolConfig, policy.signIn.schemes(definition), {
          input: definition.input.toJSONSchema(),
          output: resultSchema(definition.output.toJSONSchema()),
          ...(appResource === undefined ? {} : { resourceUri: appResource.uri }),
        }),
      );
    }
    if (appResource === undefined || appRegistration === undefined) {
      server.registerTool(name, toolConfig, toolHandler);
    } else {
      appRegistration.registerTool(server, name, toolConfig, toolHandler, appResource.uri);
    }
  }
  if (visibleAppResources.size > 0 && appRegistration !== undefined) {
    appRegistration.registerResources(server, [...visibleAppResources.values()]);
  }
  for (const tool of projection.feedback?.tools ?? []) {
    if (policy.signIn !== undefined) {
      listedTools.push(
        listedTool(tool.name, tool, policy.signIn.schemes(), {
          input: tool.inputSchema,
          output: tool.outputSchema,
        }),
      );
    }
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: sdkSchema(tool.inputSchema),
        outputSchema: sdkSchema(tool.outputSchema),
        annotations: tool.annotations,
      },
      async (input: unknown): Promise<CallToolResult> =>
        await tool.call(input, {
          client: server.server.getClientVersion(),
          tools: visibleToolNames,
          caller: await policy.resolveExecutionContext().then(feedbackCaller, () => undefined),
        }),
    );
  }
  // The SDK would list the prompt-only tools and drops `securitySchemes`, so answer the list here.
  if (policy.signIn !== undefined) {
    server.server.setRequestHandler('tools/list', () => ({ tools: listedTools }));
  }
  return server;
}

function listedTool(
  name: string,
  config: Pick<McpToolConfig, 'description' | 'title'> & { readonly annotations: ToolAnnotations },
  securitySchemes: readonly McpSecurityScheme[],
  schemas: {
    readonly input: Readonly<Record<string, unknown>>;
    readonly output: Readonly<Record<string, unknown>>;
    readonly resourceUri?: string;
  },
): Tool {
  const tool = {
    name,
    ...(config.title === undefined ? {} : { title: config.title }),
    description: config.description,
    inputSchema: { ...schemas.input, type: 'object' as const },
    outputSchema: { ...schemas.output, type: 'object' as const },
    annotations: config.annotations,
    securitySchemes,
    _meta: {
      ...(schemas.resourceUri === undefined ? {} : appToolMeta(schemas.resourceUri)),
      securitySchemes,
    },
  };
  return tool;
}

/** The metadata that connects a tool to its MCP App view, in the current and the older form. */
export function appToolMeta(resourceUri: string): Record<string, unknown> {
  return { ui: { resourceUri, visibility: ['model', 'app'] }, 'ui/resourceUri': resourceUri };
}

export function createMcpHandler(
  registry: CapabilityRegistry,
  options: McpAdapterOptions = {},
): (request: Request) => Promise<Response> {
  return createMcpHandlerWithAppRegistration(registry, options);
}

export function createMcpHandlerWithAppRegistration(
  registry: CapabilityRegistry,
  options: McpAdapterOptions = {},
  appRegistration?: McpAppRegistration,
): (request: Request) => Promise<Response> {
  createCapabilitySurfaceMap(registry.definitions);
  const config: McpAdapterConfig = validateOptions(options);
  const toolNames: ReadonlyMap<string, string> = resolveToolNames(registry, options);
  const projection: McpProjection = {
    deadlineMs: config.deadlineMs,
    toolNames,
    ...validateServerIdentity(options.serverInfo, options.instructions),
    ...resolveFeedback(remoteFeedback(options.feedback), toolNames, options.instructions),
    ...(options.surfaceExposure === undefined ? {} : { surfaceExposure: options.surfaceExposure }),
    ...(options.onToolFailure === undefined ? {} : { onToolFailure: options.onToolFailure }),
  };
  const hasPublicRead: boolean = registry.definitions.some(
    (definition: CapabilityDefinition<unknown, unknown>): boolean =>
      isPublicRead(definition) && serverBindingsFor(registry, definition).length === 1,
  );
  const authenticationRequired: boolean =
    options.bearerAuth !== undefined && (options.bearerAuth.required ?? !hasPublicRead);
  const officialHandler: ReturnType<typeof createOfficialMcpHandler> = createOfficialMcpHandler(
    async (context: McpRequestContext): Promise<McpServer> =>
      await buildMcpServer(
        registry,
        projection,
        context.requestInfo === undefined
          ? undefined
          : httpConnectionPolicy(
              context.requestInfo,
              context.authInfo,
              options,
              options.bearerAuth?.signInPrompts === true
                ? createSignInPrompts(
                    registry,
                    options.bearerAuth,
                    context.authInfo,
                    authenticationRequired,
                  )
                : undefined,
            ),
        appRegistration,
      ),
    {
      legacy: 'stateless',
      maxRequestBodySize: config.maxRequestBytes,
    },
  );

  const bearerGate: ((request: Request) => Promise<AuthInfo | Response>) | undefined =
    options.bearerAuth === undefined
      ? undefined
      : requireBearerAuth({
          verifier: options.bearerAuth.verifier,
          expectedResource: options.bearerAuth.expectedResource,
          ...(options.bearerAuth.requiredScopes === undefined
            ? {}
            : { requiredScopes: [...options.bearerAuth.requiredScopes] }),
          ...(options.bearerAuth.resourceMetadataUrl === undefined
            ? {}
            : { resourceMetadataUrl: options.bearerAuth.resourceMetadataUrl }),
        });

  return async (request: Request): Promise<Response> => {
    if (new URL(request.url).pathname !== config.endpoint) {
      return new Response(JSON.stringify({ error: { code: 'not_found', message: 'Not found.' } }), {
        status: 404,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    let authInfo: AuthInfo | undefined;
    if (
      bearerGate !== undefined &&
      (authenticationRequired || request.headers.has('authorization'))
    ) {
      const gated: Response | AuthInfo = await bearerGate(request);
      if (gated instanceof Response) return gated;
      authInfo = gated;
    }
    return officialHandler.fetch(request, authInfo === undefined ? {} : { authInfo });
  };
}
