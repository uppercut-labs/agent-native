// A fake `@cursor/sdk` module for provider-free tests. It mirrors the documented surface the
// adapter uses (Agent.create/resume, agent.send, run.stream/wait/cancel/supports, async dispose,
// and the CursorAgentError family) and embeds a sentinel in every raw field the adapter must
// never forward.
export const SENTINEL = 'RAW_PROVIDER_SENTINEL';
export const API_KEY = 'cursor_fixture_key_SECRET_SENTINEL';

export function createFakeCursorSdk({ onPrompt } = {}) {
  const log = {
    created: [],
    resumed: [],
    sent: [],
    cancels: 0,
    disposed: [],
    sendOptions: [],
  };

  class CursorAgentError extends Error {
    constructor(message, { isRetryable = false, code } = {}) {
      super(message);
      this.isRetryable = isRetryable;
      if (code !== undefined) this.code = code;
    }
  }
  class AuthenticationError extends CursorAgentError {}
  class RateLimitError extends CursorAgentError {}
  class ConfigurationError extends CursorAgentError {}
  class IntegrationNotConnectedError extends ConfigurationError {}
  class NetworkError extends CursorAgentError {}
  class AgentBusyError extends CursorAgentError {}
  class AgentNotFoundError extends CursorAgentError {}
  class UnknownAgentError extends CursorAgentError {}
  class UnsupportedRunOperationError extends ConfigurationError {}
  const errors = {
    CursorAgentError,
    AuthenticationError,
    RateLimitError,
    ConfigurationError,
    IntegrationNotConnectedError,
    NetworkError,
    AgentBusyError,
    AgentNotFoundError,
    UnknownAgentError,
    UnsupportedRunOperationError,
  };

  const persisted = new Map();
  let agentCount = 0;
  let runCount = 0;

  function makeRun(agentId, prompt, live) {
    const id = prompt.includes('long-run-id') ? 'r'.repeat(200) : `run-${++runCount}`;
    let release;
    const ended = new Promise((resolve) => {
      release = resolve;
    });
    live.add(release);
    const message = (type, extra = {}) => ({ type, agent_id: agentId, run_id: id, ...extra });
    const status = (value, extra = {}) => message('status', { status: value, ...extra });
    const call = (value) =>
      message('tool_call', {
        call_id: 'call-1',
        name: `${SENTINEL}-tool`,
        status: value,
        args: { command: SENTINEL },
        result: { output: SENTINEL },
      });
    const usage = (totalTokens) =>
      message('usage', {
        usage: { inputTokens: 1, outputTokens: 2, totalTokens, [`${SENTINEL}-extra`]: SENTINEL },
      });
    const finished = (extra = {}) => ({
      id,
      status: 'finished',
      result: `${SENTINEL} final text`,
      durationMs: 5,
      git: { branches: [{ repoUrl: `https://example.invalid/${SENTINEL}` }] },
      ...extra,
    });
    let cancelSupported = !prompt.includes('cancel-unsupported');
    let streamSupported = !prompt.includes('no-stream');
    const run = {
      id,
      supports(operation) {
        if (operation === 'cancel') return cancelSupported;
        if (operation === 'stream') return streamSupported;
        return true;
      },
      unsupportedReason: () => SENTINEL,
      async *stream() {
        yield message('system', { subtype: 'init', tools: [SENTINEL] });
        yield message('user', {
          message: { role: 'user', content: [{ type: 'text', text: SENTINEL }] },
        });
        yield status('CREATING');
        yield status('RUNNING', { message: SENTINEL });
        yield message('thinking', { text: SENTINEL });
        yield message('assistant', {
          message: { role: 'assistant', content: [{ type: 'text', text: SENTINEL }] },
        });
        yield status('RUNNING');
        if (prompt.includes('stream-throws')) {
          throw new NetworkError(SENTINEL, { isRetryable: true });
        }
        if (prompt.includes('many-tools')) {
          for (let index = 0; index < 300; index += 1) yield call('running');
          return;
        }
        if (prompt.includes('hang') || prompt.includes('cancel-unsupported')) {
          await ended;
          yield status('CANCELLED');
          return;
        }
        if (prompt.includes('cut')) return;
        yield call('running');
        yield call('completed');
        if (prompt.includes('bad-usage')) {
          for (const totalTokens of [-1, 1.5, '42', Number.NaN, undefined])
            yield usage(totalTokens);
        } else if (!prompt.includes('result-usage')) {
          yield usage(42);
        }
        yield status('FINISHED');
      },
      async wait() {
        if (prompt.includes('wait-never') || prompt.includes('cut')) return new Promise(() => {});
        if (prompt.includes('hang') || prompt.includes('cancel-unsupported')) {
          await ended;
          return { id, status: 'cancelled' };
        }
        if (prompt.includes('wait-rejects')) throw new AuthenticationError(SENTINEL);
        if (prompt.includes('bad-wait')) return undefined;
        if (prompt.includes('bad-status')) return { id, status: SENTINEL };
        if (prompt.includes('fail-auth')) {
          return { id, status: 'error', error: { message: SENTINEL, code: 'unauthenticated' } };
        }
        if (prompt.includes('fail')) {
          return { id, status: 'error', error: { message: SENTINEL, code: SENTINEL } };
        }
        if (prompt.includes('result-usage')) return finished({ usage: { totalTokens: 7 } });
        if (prompt.includes('bad-usage')) return finished({ usage: { totalTokens: Number.NaN } });
        return finished({ usage: { totalTokens: 42 } });
      },
      async cancel() {
        log.cancels += 1;
        release();
      },
    };
    return run;
  }

  function makeAgent(agentId, options) {
    const live = new Set();
    let closed = false;
    persisted.set(agentId, { cwd: options.local?.cwd });
    return {
      agentId,
      async send(prompt, sendOptions) {
        log.sent.push(prompt);
        log.sendOptions.push(sendOptions);
        if (closed) throw new AgentNotFoundError(SENTINEL);
        if (prompt.includes('startup-auth')) throw new AuthenticationError(SENTINEL);
        if (prompt.includes('startup-key')) {
          throw new ConfigurationError(SENTINEL, { code: 'BAD_USER_API_KEY' });
        }
        if (prompt.includes('startup-github')) {
          throw new IntegrationNotConnectedError(SENTINEL);
        }
        if (prompt.includes('startup-config')) throw new ConfigurationError(SENTINEL);
        if (prompt.includes('startup-usage')) {
          throw new ConfigurationError(SENTINEL, { code: 'usage_limit_exceeded' });
        }
        if (prompt.includes('startup-retry')) {
          throw new NetworkError(SENTINEL, { isRetryable: true });
        }
        if (prompt.includes('startup-limit')) {
          throw new RateLimitError(SENTINEL, { isRetryable: true });
        }
        if (prompt.includes('startup-fatal')) throw new UnknownAgentError(SENTINEL);
        if (prompt.includes('startup-busy')) throw new AgentBusyError(SENTINEL);
        if (prompt.includes('startup-plain')) throw new Error(SENTINEL);
        if (prompt.includes('startup-hang')) return new Promise(() => {});
        if (prompt.includes('bad-run')) return { id: 'x' };
        const cwd = persisted.get(agentId)?.cwd;
        if (onPrompt) await onPrompt({ cwd, prompt });
        return makeRun(agentId, prompt, live);
      },
      async [Symbol.asyncDispose]() {
        if (closed) return;
        closed = true;
        log.disposed.push(agentId);
        for (const release of live) release();
      },
    };
  }

  const Agent = {
    async create(options) {
      log.created.push(structuredClone(options));
      if (options.model.id === 'create-fails') throw new ConfigurationError(SENTINEL);
      if (options.model.id === 'create-hangs') return new Promise(() => {});
      agentCount += 1;
      const agentId = options.cloud ? `bc-fixture-${agentCount}` : `local-fixture-${agentCount}`;
      return makeAgent(agentId, options);
    },
    async resume(agentId, options) {
      log.resumed.push({ agentId, options: structuredClone(options) });
      if (agentId.includes('missing')) throw new AgentNotFoundError(SENTINEL);
      if (!persisted.has(agentId)) {
        if (options.cloud) throw new AgentNotFoundError(SENTINEL);
        // A local agent unknown to this store comes back as a different, fresh agent.
        agentCount += 1;
        return makeAgent(`local-fresh-${agentCount}`, options);
      }
      return makeAgent(agentId, {
        ...options,
        local: options.local ?? { cwd: persisted.get(agentId).cwd },
      });
    },
  };

  return { sdk: { Agent, ...errors }, log, errors };
}
