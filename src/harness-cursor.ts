import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  HarnessError,
  assertHarnessSupport,
  createHarnessEvent,
  type CancelHarnessTurnRequest,
  type CloseHarnessSessionRequest,
  type HarnessDescriptor,
  type HarnessEvent,
  type HarnessFailureReason,
  type HarnessFeature,
  type HarnessSessionRef,
  type HarnessTarget,
  type OpenHarnessSessionRequest,
  type ProgrammaticHarnessAdapter,
  type ResumeHarnessSessionRequest,
  type RunHarnessTurnRequest,
} from './harness.js';

/** An MCP endpoint the Cursor agent may call. Only URL transports are accepted. */
export type CursorMcpServer = {
  readonly type?: 'http' | 'sse';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
};

export type CursorLocalConfig = {
  /** Run the agent's tools inside Cursor's sandbox. Defaults to true. */
  readonly sandbox?: boolean;
  /** MCP servers re-passed on every create and resume. */
  readonly mcpServers?: Readonly<Record<string, CursorMcpServer>>;
};

export type CursorCloudConfig = {
  readonly repository: { readonly url: string; readonly startingRef: string };
  /** Defaults to false: the adapter never opens a pull request unless asked. */
  readonly autoCreatePR?: boolean;
  /** Defaults to true: no reviewer is requested unless the caller opts in. */
  readonly skipReviewerRequest?: boolean;
  /** HTTPS servers with authentication headers; re-passed on every create and resume. */
  readonly mcpServers?: Readonly<Record<string, CursorMcpServer>>;
};

export type CursorHarnessOptions = {
  /** The only credential source. The adapter never reads CURSOR_API_KEY or any other ambient value. */
  readonly apiKey: string;
  /** Explicit model id. The adapter never substitutes another model. */
  readonly model: string;
  /**
   * Optional parameters of that model as listed by `Cursor.models.list()`, for example
   * `{ fast: 'false' }`. Without them Cursor applies the model's default variant, which can be
   * a different (for some models a faster and costlier) variant than the one you intend.
   */
  readonly modelParams?: Readonly<Record<string, string>>;
  /** Enables the local target. Requests still carry their own explicit workspace. */
  readonly local?: CursorLocalConfig;
  /** Enables the cloud target for exactly one explicit repository. */
  readonly cloud?: CursorCloudConfig;
  /** An already loaded `@cursor/sdk` module. Defaults to importing the optional peer lazily. */
  readonly sdk?: CursorSdk;
  readonly requestTimeoutMs?: number;
  readonly turnTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
};

// Structural subset of `@cursor/sdk` (1.5.x). The package is an optional peer, so its
// types are never imported; compatibility is checked against the real declarations.
type ErrorClass = abstract new (...args: never[]) => Error;

export type CursorRunResult = {
  readonly status: string;
  readonly error?: { readonly code?: string };
  readonly usage?: { readonly totalTokens?: number };
};

export type CursorRun = {
  readonly id: string;
  supports(operation: 'stream' | 'wait' | 'cancel' | 'conversation'): boolean;
  stream(): AsyncIterable<unknown>;
  wait(): Promise<CursorRunResult>;
  cancel(): Promise<void>;
};

export type CursorAgent = {
  readonly agentId: string;
  send(message: string): Promise<CursorRun>;
  [Symbol.asyncDispose](): Promise<void>;
};

export type CursorAgentOptions = {
  apiKey: string;
  model: { id: string; params?: { id: string; value: string }[] };
  local?: {
    cwd: string;
    settingSources: never[];
    sandboxOptions: { enabled: boolean };
  };
  cloud?: {
    repos: { url: string; startingRef: string }[];
    autoCreatePR: boolean;
    skipReviewerRequest: boolean;
  };
  mcpServers?: Record<
    string,
    { type?: 'http' | 'sse'; url: string; headers?: Record<string, string> }
  >;
};

export type CursorSdk = {
  readonly Agent: {
    create(options: CursorAgentOptions): Promise<CursorAgent> | CursorAgent;
    resume(agentId: string, options: CursorAgentOptions): Promise<CursorAgent> | CursorAgent;
  };
  readonly CursorAgentError?: ErrorClass;
  readonly AuthenticationError?: ErrorClass;
  readonly RateLimitError?: ErrorClass;
  readonly ConfigurationError?: ErrorClass;
  readonly IntegrationNotConnectedError?: ErrorClass;
  readonly NetworkError?: ErrorClass;
  readonly AgentBusyError?: ErrorClass;
  readonly AgentNotFoundError?: ErrorClass;
  readonly UnsupportedRunOperationError?: ErrorClass;
};

const SDK_MISSING_GUIDANCE: string =
  'Cursor SDK unavailable. Install @cursor/sdk or pass the loaded module as the sdk option.';
const USAGE_LIMIT_GUIDANCE: string =
  'Cursor refused the request because the account has no usage available. Check its usage limit or billing.';
const AUTHENTICATION_GUIDANCE: string =
  'Cursor rejected the API key or account access. Check the apiKey given to the adapter.';

export class CursorHarnessError extends HarnessError {
  constructor(reason: HarnessFailureReason, guidance?: string) {
    super(reason);
    if (guidance !== undefined) this.message = guidance;
    else if (reason === 'authentication-required') this.message = AUTHENTICATION_GUIDANCE;
  }
}

const PROGRESS_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  CREATING: 'Cursor is preparing the agent.',
  RUNNING: 'Cursor is working.',
});
const TOOL_MESSAGE: string = 'Cursor is using a tool.';
const EVENT_LIMIT: number = 256;
const PROMPT_LIMIT: number = 65_536;
const EXPIRED: unique symbol = Symbol('expired');

type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function text(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    !/[\p{Cc}]/u.test(value)
  );
}
function identifier(value: unknown, limit: number): string {
  if (!text(value, limit)) throw new CursorHarnessError('provider-failed');
  return value;
}
function bounded(value: number | undefined, fallback: number, maximum: number): number {
  const result: number = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) {
    throw new CursorHarnessError('invalid-request');
  }
  return result;
}
// Cursor reports an exhausted allowance as a ConfigurationError whose code is usage_limit_exceeded.
function usageLimited(error: unknown): boolean {
  return object(error) && /^usage_limit/i.test(String(error['code'] ?? ''));
}
function settle<T>(work: () => T | Promise<T>): Promise<T> {
  return Promise.resolve().then(work);
}
function ignore(): void {}

type Deadline = { readonly expired: Promise<typeof EXPIRED>; clear(): void };
function deadline(milliseconds: number): Deadline {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired: Promise<typeof EXPIRED> = new Promise<typeof EXPIRED>(
    (resolve: (value: typeof EXPIRED) => void): void => {
      timer = setTimeout((): void => resolve(EXPIRED), milliseconds);
    },
  );
  return {
    expired,
    clear(): void {
      if (timer) clearTimeout(timer);
    },
  };
}
async function within<T>(
  work: Promise<T>,
  milliseconds: number,
  late?: (value: T) => void,
): Promise<T> {
  const limit: Deadline = deadline(milliseconds);
  try {
    const result: T | typeof EXPIRED = await Promise.race([work, limit.expired]);
    if (result === EXPIRED) {
      work.then(late ?? ignore, ignore);
      throw new CursorHarnessError('timeout');
    }
    return result;
  } finally {
    limit.clear();
  }
}

function copyMcpServers(
  servers: Readonly<Record<string, CursorMcpServer>> | undefined,
  target: HarnessTarget,
): CursorAgentOptions['mcpServers'] {
  if (servers === undefined) return undefined;
  if (!object(servers)) throw new CursorHarnessError('invalid-request');
  const names: string[] = Object.keys(servers);
  if (names.length === 0 || names.length > 16) throw new CursorHarnessError('invalid-request');
  const copy: NonNullable<CursorAgentOptions['mcpServers']> = {};
  for (const name of names) {
    const server: unknown = servers[name];
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name) || !object(server)) {
      throw new CursorHarnessError('invalid-request');
    }
    const type: unknown = server['type'];
    if (type !== undefined && type !== 'http' && type !== 'sse') {
      throw new CursorHarnessError('invalid-request');
    }
    const url: URL = parseUrl(server['url']);
    const headers: unknown = server['headers'];
    if (target === 'cloud' && url.protocol !== 'https:') {
      throw new CursorHarnessError('invalid-request');
    }
    let copiedHeaders: Record<string, string> | undefined;
    if (headers !== undefined) {
      if (!object(headers)) throw new CursorHarnessError('invalid-request');
      copiedHeaders = {};
      for (const [header, value] of Object.entries(headers)) {
        if (!/^[A-Za-z0-9-]{1,64}$/.test(header) || !text(value, 4096)) {
          throw new CursorHarnessError('invalid-request');
        }
        copiedHeaders[header] = value;
      }
    }
    // A cloud agent reaches the endpoint from Cursor's infrastructure, so it must be authenticated.
    if (
      target === 'cloud' &&
      (copiedHeaders === undefined || Object.keys(copiedHeaders).length === 0)
    ) {
      throw new CursorHarnessError('invalid-request');
    }
    copy[name] = {
      ...(type === undefined ? {} : { type }),
      url: url.href,
      ...(copiedHeaders === undefined ? {} : { headers: copiedHeaders }),
    };
  }
  return copy;
}
function copyModelParams(
  params: Readonly<Record<string, string>> | undefined,
): { id: string; value: string }[] | undefined {
  if (params === undefined) return undefined;
  if (!object(params)) throw new CursorHarnessError('invalid-request');
  const names: string[] = Object.keys(params);
  if (names.length === 0 || names.length > 8) throw new CursorHarnessError('invalid-request');
  return names.map((id: string): { id: string; value: string } => {
    const value: unknown = params[id];
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id) || !text(value, 128)) {
      throw new CursorHarnessError('invalid-request');
    }
    return { id, value };
  });
}
function parseUrl(value: unknown): URL {
  if (!text(value, 2048)) throw new CursorHarnessError('invalid-request');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CursorHarnessError('invalid-request');
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new CursorHarnessError('invalid-request');
  }
  return url;
}

type SessionState = {
  readonly target: HarnessTarget;
  readonly workspace?: string;
  readonly agent: CursorAgent;
  closed: boolean;
  disposal?: Promise<void>;
  cleanupFailure?: HarnessFailureReason;
  active?: { run?: CursorRun; turnId?: string };
};

function validSdk(value: unknown): value is CursorSdk {
  if (!object(value)) return false;
  const agent: unknown = value['Agent'];
  return (
    (typeof agent === 'function' || object(agent)) &&
    typeof (agent as JsonObject)['create'] === 'function' &&
    typeof (agent as JsonObject)['resume'] === 'function'
  );
}

export function createCursorHarnessAdapter(
  input: CursorHarnessOptions,
): ProgrammaticHarnessAdapter {
  const options: Readonly<CursorHarnessOptions> = Object.freeze({ ...input });
  const candidateKey: unknown = options.apiKey;
  if (
    typeof candidateKey !== 'string' ||
    candidateKey.length < 8 ||
    candidateKey.length > 1024 ||
    /[\s\p{Cc}]/u.test(candidateKey) ||
    typeof options.model !== 'string' ||
    !/^[A-Za-z0-9._:/-]{1,128}$/.test(options.model) ||
    (options.local === undefined && options.cloud === undefined) ||
    (options.local !== undefined &&
      (!object(options.local) ||
        (options.local.sandbox !== undefined && typeof options.local.sandbox !== 'boolean'))) ||
    (options.sdk !== undefined && !validSdk(options.sdk))
  ) {
    throw new CursorHarnessError('invalid-request');
  }
  const apiKey: string = options.apiKey;
  const modelParams: { id: string; value: string }[] | undefined = copyModelParams(
    options.modelParams,
  );
  const localMcp: CursorAgentOptions['mcpServers'] = options.local
    ? copyMcpServers(options.local.mcpServers, 'local')
    : undefined;
  let cloudSettings: NonNullable<CursorAgentOptions['cloud']> | undefined;
  let cloudMcp: CursorAgentOptions['mcpServers'];
  if (options.cloud !== undefined) {
    const cloud: CursorCloudConfig = options.cloud;
    if (
      !object(cloud) ||
      !object(cloud.repository) ||
      !text(cloud.repository.startingRef, 256) ||
      (cloud.autoCreatePR !== undefined && typeof cloud.autoCreatePR !== 'boolean') ||
      (cloud.skipReviewerRequest !== undefined && typeof cloud.skipReviewerRequest !== 'boolean')
    ) {
      throw new CursorHarnessError('invalid-request');
    }
    const repository: URL = parseUrl(cloud.repository.url);
    if (repository.protocol !== 'https:' || repository.search !== '' || repository.hash !== '') {
      throw new CursorHarnessError('invalid-request');
    }
    cloudSettings = {
      repos: [{ url: repository.href, startingRef: cloud.repository.startingRef }],
      autoCreatePR: cloud.autoCreatePR ?? false,
      skipReviewerRequest: cloud.skipReviewerRequest ?? true,
    };
    cloudMcp = copyMcpServers(cloud.mcpServers, 'cloud');
  }
  const requestTimeout: number = bounded(options.requestTimeoutMs, 30_000, 300_000);
  const turnTimeout: number = bounded(options.turnTimeoutMs, 180_000, 3_600_000);
  const shutdownTimeout: number = bounded(options.shutdownTimeoutMs, 2000, 10_000);
  const model: string = options.model;
  const sandbox: boolean = options.local?.sandbox ?? true;
  const targets: HarnessTarget[] = [];
  if (options.local !== undefined) targets.push('local');
  if (cloudSettings !== undefined) targets.push('cloud');
  const features: HarnessFeature[] = ['resume', 'cancel', 'usage'];
  // MCP is advertised only when every enabled target has its own configured server set.
  if (
    (options.local === undefined || localMcp !== undefined) &&
    (cloudSettings === undefined || cloudMcp !== undefined)
  ) {
    features.push('mcp');
  }
  const descriptor: HarnessDescriptor = Object.freeze({
    provider: 'cursor',
    targets: Object.freeze(targets),
    features: Object.freeze(features),
  });
  const sessions: Map<string, SessionState> = new Map();
  let loaded: Promise<CursorSdk> | undefined;

  function loadSdk(): Promise<CursorSdk> {
    loaded ??= (async (): Promise<CursorSdk> => {
      if (options.sdk !== undefined) return options.sdk;
      const specifier: string = '@cursor/sdk';
      let module: unknown;
      try {
        module = await import(specifier);
      } catch {
        throw new CursorHarnessError('provider-unavailable', SDK_MISSING_GUIDANCE);
      }
      if (!validSdk(module))
        throw new CursorHarnessError('provider-unavailable', SDK_MISSING_GUIDANCE);
      return module;
    })();
    loaded.catch(ignore);
    return loaded;
  }

  function classify(sdk: CursorSdk, error: unknown): HarnessFailureReason {
    if (error instanceof HarnessError) return error.reason;
    const is = (candidate: ErrorClass | undefined): boolean =>
      typeof candidate === 'function' && error instanceof candidate;
    const retryable: boolean = object(error) && error['isRetryable'] === true;
    if (is(sdk.UnsupportedRunOperationError)) return 'unsupported-feature';
    if (is(sdk.AuthenticationError) || is(sdk.IntegrationNotConnectedError)) {
      return 'authentication-required';
    }
    if (is(sdk.AgentNotFoundError)) return 'session-not-found';
    if (is(sdk.AgentBusyError)) return 'turn-active';
    if (is(sdk.ConfigurationError)) {
      // An exhausted allowance or prepaid balance is a valid request the account cannot serve.
      if (usageLimited(error)) return 'provider-unavailable';
      // A rejected key is reported as a configuration error carrying this fixed backend code.
      return object(error) && /BAD_USER_API_KEY/.test(String(error['code'] ?? error['message']))
        ? 'authentication-required'
        : 'invalid-request';
    }
    if (is(sdk.CursorAgentError)) return retryable ? 'provider-unavailable' : 'provider-failed';
    return 'provider-failed';
  }
  function translate(sdk: CursorSdk, error: unknown): CursorHarnessError {
    const reason: HarnessFailureReason = classify(sdk, error);
    if (error instanceof CursorHarnessError && error.reason === reason) return error;
    return new CursorHarnessError(
      reason,
      reason === 'provider-unavailable' && usageLimited(error) ? USAGE_LIMIT_GUIDANCE : undefined,
    );
  }

  async function workspaceFor(path: unknown): Promise<string> {
    if (typeof path !== 'string' || !isAbsolute(path))
      throw new CursorHarnessError('invalid-request');
    try {
      const canonical: string = await realpath(path);
      if (!(await stat(canonical)).isDirectory()) throw new CursorHarnessError('invalid-request');
      return canonical;
    } catch {
      throw new CursorHarnessError('invalid-request');
    }
  }
  function modelSelection(): CursorAgentOptions['model'] {
    return modelParams === undefined
      ? { id: model }
      : { id: model, params: modelParams.map((entry) => ({ ...entry })) };
  }
  function agentOptions(target: HarnessTarget, workspace: string | undefined): CursorAgentOptions {
    if (target === 'local') {
      return {
        apiKey,
        model: modelSelection(),
        local: {
          cwd: workspace as string,
          // Ambient Cursor rules, team MCP servers and plugins are not loaded.
          settingSources: [],
          sandboxOptions: { enabled: sandbox },
        },
        ...(localMcp === undefined ? {} : { mcpServers: { ...localMcp } }),
      };
    }
    const cloud: NonNullable<CursorAgentOptions['cloud']> = cloudSettings as NonNullable<
      CursorAgentOptions['cloud']
    >;
    return {
      apiKey,
      model: modelSelection(),
      cloud: { ...cloud, repos: cloud.repos.map((repo) => ({ ...repo })) },
      ...(cloudMcp === undefined ? {} : { mcpServers: { ...cloudMcp } }),
    };
  }
  function checkedTarget(target: unknown): HarnessTarget {
    if (target !== 'local' && target !== 'cloud') throw new CursorHarnessError('invalid-request');
    assertHarnessSupport(descriptor, target);
    return target;
  }
  function requireNoWorkspace(request: object, target: HarnessTarget): void {
    // A cloud request never carries, and the adapter never uploads, a local workspace.
    if (target === 'cloud' && 'workspace' in request)
      throw new CursorHarnessError('invalid-request');
  }
  function stateFor(session: HarnessSessionRef, allowClosed: boolean = false): SessionState {
    if (session.provider !== 'cursor') throw new CursorHarnessError('session-not-found');
    const state: SessionState | undefined = sessions.get(session.sessionId);
    if (!state || state.target !== session.target)
      throw new CursorHarnessError('session-not-found');
    if (state.closed && !allowClosed) throw new CursorHarnessError('session-closed');
    return state;
  }
  function disposeQuietly(agent: CursorAgent): void {
    settle((): Promise<void> => agent[Symbol.asyncDispose]()).catch(ignore);
  }
  // Releases adapter-owned resources once; later calls share the same disposal.
  function release(state: SessionState): Promise<void> {
    state.closed = true;
    const run: CursorRun | undefined = state.active?.run;
    if (run) cancelQuietly(run);
    state.disposal ??= settle((): Promise<void> => state.agent[Symbol.asyncDispose]()).catch(
      (): void => {
        state.cleanupFailure ??= 'provider-failed';
      },
    );
    return state.disposal;
  }
  // Internal cleanup never throws and never waits longer than the shutdown bound.
  async function releaseWithin(state: SessionState, milliseconds: number): Promise<void> {
    const limit: Deadline = deadline(milliseconds);
    try {
      await Promise.race([release(state), limit.expired]);
    } finally {
      limit.clear();
    }
  }
  function cancelQuietly(run: CursorRun): void {
    settle((): Promise<void> | undefined =>
      run.supports('cancel') ? run.cancel() : undefined,
    ).catch(ignore);
  }
  function register(
    sdk: CursorSdk,
    agent: CursorAgent,
    target: HarnessTarget,
    workspace: string | undefined,
    expectedId: string | undefined,
  ): HarnessSessionRef {
    try {
      const sessionId: string = identifier(agent.agentId, 1024);
      // A cloud agent id starts with bc-; a local id never does. Anything else is not this target.
      if (sessionId.startsWith('bc-') !== (target === 'cloud')) {
        throw new CursorHarnessError('provider-failed');
      }
      if (expectedId !== undefined && sessionId !== expectedId) {
        throw new CursorHarnessError('session-not-found');
      }
      const existing: SessionState | undefined = sessions.get(sessionId);
      if (existing && !existing.closed) throw new CursorHarnessError('provider-failed');
      const session: HarnessSessionRef = createHarnessEvent({
        type: 'session-started',
        session: { provider: 'cursor', target, sessionId },
      }).session;
      sessions.set(sessionId, {
        target,
        ...(workspace === undefined ? {} : { workspace }),
        agent,
        closed: false,
      });
      return session;
    } catch (error: unknown) {
      disposeQuietly(agent);
      throw translate(sdk, error);
    }
  }

  return {
    async describe(): Promise<HarnessDescriptor> {
      return descriptor;
    },
    async openSession(request: OpenHarnessSessionRequest): Promise<HarnessSessionRef> {
      const target: HarnessTarget = checkedTarget(request?.target);
      requireNoWorkspace(request, target);
      const workspace: string | undefined =
        request.target === 'local' ? await workspaceFor(request.workspace) : undefined;
      const sdk: CursorSdk = await loadSdk();
      let agent: CursorAgent;
      try {
        agent = await within(
          settle((): Promise<CursorAgent> | CursorAgent =>
            sdk.Agent.create(agentOptions(target, workspace)),
          ),
          requestTimeout,
          disposeQuietly,
        );
      } catch (error: unknown) {
        throw translate(sdk, error);
      }
      return register(sdk, agent, target, workspace, undefined);
    },
    async resumeSession(request: ResumeHarnessSessionRequest): Promise<HarnessSessionRef> {
      const target: HarnessTarget = checkedTarget(request?.target);
      assertHarnessSupport(descriptor, target, 'resume');
      requireNoWorkspace(request, target);
      const reference: HarnessSessionRef = request.session;
      if (reference.provider !== 'cursor' || reference.target !== target) {
        throw new CursorHarnessError('session-not-found');
      }
      if (
        !text(reference.sessionId, 1024) ||
        reference.sessionId.startsWith('bc-') !== (target === 'cloud')
      ) {
        throw new CursorHarnessError('invalid-request');
      }
      const workspace: string | undefined =
        request.target === 'local' ? await workspaceFor(request.workspace) : undefined;
      const existing: SessionState | undefined = sessions.get(reference.sessionId);
      if (existing) {
        if (existing.target !== target) throw new CursorHarnessError('session-not-found');
        if (existing.workspace !== workspace) throw new CursorHarnessError('invalid-request');
        if (existing.active) throw new CursorHarnessError('turn-active');
        if (!existing.closed) {
          return createHarnessEvent({ type: 'session-started', session: reference }).session;
        }
      }
      const sdk: CursorSdk = await loadSdk();
      let agent: CursorAgent;
      try {
        // Inline MCP servers are not persisted by Cursor, so they are passed again here.
        agent = await within(
          settle((): Promise<CursorAgent> | CursorAgent =>
            sdk.Agent.resume(reference.sessionId, agentOptions(target, workspace)),
          ),
          requestTimeout,
          disposeQuietly,
        );
      } catch (error: unknown) {
        throw translate(sdk, error);
      }
      return register(sdk, agent, target, workspace, reference.sessionId);
    },
    async *runTurn({
      session,
      prompt,
    }: RunHarnessTurnRequest): AsyncGenerator<HarnessEvent, void, undefined> {
      const state: SessionState = stateFor(session);
      if (state.active) throw new CursorHarnessError('turn-active');
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > PROMPT_LIMIT) {
        throw new CursorHarnessError('invalid-request');
      }
      const active: NonNullable<SessionState['active']> = {};
      state.active = active;
      const limit: Deadline = deadline(turnTimeout);
      let started: boolean = false;
      let terminal: boolean = false;
      let broken: boolean = false;
      let current: CursorRun | undefined;
      try {
        const sdk: CursorSdk = await loadSdk();
        let run: CursorRun;
        try {
          run = await within(
            settle((): Promise<CursorRun> => state.agent.send(prompt)),
            requestTimeout,
            cancelQuietly,
          );
        } catch (error: unknown) {
          // The run never started, so the session stays usable unless its state is unknown.
          if (error instanceof HarnessError && error.reason === 'timeout') broken = true;
          throw translate(sdk, error);
        }
        if (
          !object(run) ||
          typeof run.wait !== 'function' ||
          typeof run.supports !== 'function' ||
          typeof run.stream !== 'function' ||
          !text(run.id, 128)
        ) {
          broken = true;
          throw new CursorHarnessError('provider-failed');
        }
        const turnId: string = run.id;
        current = run;
        active.run = run;
        active.turnId = turnId;
        started = true;
        yield createHarnessEvent({ type: 'turn-started', session, turnId });

        let failure: HarnessFailureReason | undefined;
        let emitted: number = 0;
        let lastProgress: string | undefined;
        let sawUsage: boolean = false;
        const usageEvent = (quantity: unknown): HarnessEvent | undefined => {
          if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 0) {
            return undefined;
          }
          sawUsage = true;
          return createHarnessEvent({ type: 'usage', session, turnId, unit: 'tokens', quantity });
        };
        try {
          if (run.supports('stream')) {
            const iterator: AsyncIterator<unknown> = run.stream()[Symbol.asyncIterator]();
            while (true) {
              const step: IteratorResult<unknown> | typeof EXPIRED = await Promise.race([
                iterator.next(),
                limit.expired,
              ]);
              if (step === EXPIRED) {
                failure = 'timeout';
                settle((): Promise<IteratorResult<unknown>> | undefined =>
                  iterator.return?.(),
                ).catch(ignore);
                break;
              }
              if (step.done) break;
              const message: unknown = step.value;
              if (!object(message)) continue;
              let event: HarnessEvent | undefined;
              if (message['type'] === 'tool_call' && message['status'] === 'running') {
                event = createHarnessEvent({
                  type: 'tool',
                  session,
                  turnId,
                  message: TOOL_MESSAGE,
                });
              } else if (message['type'] === 'status') {
                const progress: string | undefined = PROGRESS_MESSAGES[String(message['status'])];
                if (progress !== undefined && progress !== lastProgress) {
                  lastProgress = progress;
                  event = createHarnessEvent({
                    type: 'progress',
                    session,
                    turnId,
                    message: progress,
                  });
                }
              } else if (message['type'] === 'usage' && object(message['usage'])) {
                event = usageEvent(message['usage']['totalTokens']);
              }
              // Bounds the number of status events; the stream is still drained.
              if (event !== undefined && emitted < EVENT_LIMIT) {
                emitted += 1;
                yield event;
              }
            }
          }
          if (failure === undefined) {
            const result: CursorRunResult | typeof EXPIRED = await Promise.race([
              run.wait(),
              limit.expired,
            ]);
            if (result === EXPIRED) {
              failure = 'timeout';
            } else {
              const usage: HarnessEvent | undefined =
                !sawUsage && object(result) && object(result['usage'])
                  ? usageEvent(result['usage']['totalTokens'])
                  : undefined;
              if (usage !== undefined) yield usage;
              const status: unknown = object(result) ? result['status'] : undefined;
              const failureCode: unknown =
                object(result) && object(result['error']) ? result['error']['code'] : undefined;
              if (status === 'finished') {
                terminal = true;
                yield createHarnessEvent({ type: 'completed', session, turnId });
                return;
              }
              if (status === 'cancelled') {
                terminal = true;
                yield createHarnessEvent({ type: 'cancelled', session, turnId });
                return;
              }
              if (status === 'error') {
                // The agent ran and failed; the session stays usable for another turn.
                terminal = true;
                yield createHarnessEvent({
                  type: 'failed',
                  session,
                  turnId,
                  reason:
                    typeof failureCode === 'string' &&
                    /unauthenticated|unauthorized|authentication|api_key|GITHUB_NO_USER_CREDENTIALS/i.test(
                      failureCode,
                    )
                      ? 'authentication-required'
                      : 'provider-failed',
                });
                return;
              }
              // Any other status breaks the provider contract, so the run state is unknown.
              failure = 'provider-failed';
            }
          }
        } catch (error: unknown) {
          if (terminal) throw error;
          failure = translate(sdk, error).reason;
        }
        // The stream broke, the run stalled, or the deadline passed: the run state is unknown.
        broken = true;
        cancelQuietly(run);
        terminal = true;
        yield createHarnessEvent({
          type: 'failed',
          session,
          turnId,
          reason: failure ?? 'provider-failed',
        });
      } finally {
        limit.clear();
        delete state.active;
        if (started && !terminal) {
          // The consumer abandoned the stream or an unexpected error escaped.
          broken = true;
          if (current) cancelQuietly(current);
        }
        if (broken) await releaseWithin(state, shutdownTimeout);
      }
    },
    async cancelTurn({ session, turnId }: CancelHarnessTurnRequest): Promise<void> {
      const state: SessionState = stateFor(session);
      const run: CursorRun | undefined = state.active?.run;
      if (!run || state.active?.turnId !== turnId) throw new CursorHarnessError('turn-not-found');
      const sdk: CursorSdk = await loadSdk();
      try {
        // Cancellation is checked against this run, not assumed from the descriptor.
        if (!run.supports('cancel')) throw new CursorHarnessError('unsupported-feature');
        await within(
          settle((): Promise<void> => run.cancel()),
          requestTimeout,
        );
      } catch (error: unknown) {
        throw translate(sdk, error);
      }
    },
    async closeSession({ session }: CloseHarnessSessionRequest): Promise<void> {
      const state: SessionState = stateFor(session, true);
      const limit: Deadline = deadline(shutdownTimeout);
      try {
        const done: undefined | typeof EXPIRED = await Promise.race([
          release(state).then((): undefined => undefined),
          limit.expired,
        ]);
        if (done === EXPIRED) throw new CursorHarnessError('timeout');
      } finally {
        limit.clear();
      }
      const failure: HarnessFailureReason | undefined = state.cleanupFailure;
      if (failure !== undefined) {
        // A cleanup failure is reported once; closing again is then idempotent.
        delete state.cleanupFailure;
        throw new CursorHarnessError(failure);
      }
    },
  };
}
