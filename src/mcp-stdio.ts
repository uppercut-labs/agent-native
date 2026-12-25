// Local MCP over stdio. The official SDK's serveStdio owns the wire: it reads newline-delimited
// JSON-RPC from the input stream, decides each connection's protocol era from its opening
// message (a 2025 initialize handshake or a 2026-07-28 envelope), validates every envelope, and
// writes only protocol messages to the output stream. This module supplies the server factory,
// built from the same tool projection as the Streamable HTTP adapter.
import type { Readable, Writable } from 'node:stream';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  type StdioServerHandle,
  serveStdio,
  StdioServerTransport,
} from '@modelcontextprotocol/server/stdio';
import { createCapabilitySurfaceMap } from './core/composition.js';
import type { CapabilityDefinition } from './core/contracts.js';
import type { CapabilityRegistry } from './core/registry.js';
import type { CapabilitySurfaceExposure } from './discovery.js';
import type { Feedback, FeedbackOptions } from './feedback.js';
import {
  buildMcpServer,
  isPublicRead,
  type McpConnectionPolicy,
  type McpExecutionContext,
  type McpProjection,
  type McpServerInfo,
  type McpToolFailure,
  resolveFeedback,
  resolveToolNames,
  validateDeadline,
  validateServerIdentity,
} from './mcp-core.js';

const DEFAULT_MAX_MESSAGE_BYTES: number = 1024 * 1024;
const MAX_MESSAGE_BYTES: number = 16 * 1024 * 1024;

export type McpStdioOptions = {
  /**
   * The local caller policy, required. It returns the caller and authorization port for each
   * tool call. A stdio client is whoever started this process; the application decides what
   * that caller may run. There is no anonymous default.
   */
  readonly resolveExecutionContext: () => McpExecutionContext | Promise<McpExecutionContext>;
  readonly surfaceExposure?: CapabilitySurfaceExposure;
  // Narrows the listed public reads. Everything else needs discoverProtected.
  readonly canDiscover?: (
    definition: CapabilityDefinition<unknown, unknown>,
  ) => boolean | Promise<boolean>;
  /**
   * Lists a protected read, a write or a destructive capability when it returns true. Without it,
   * only public reads are listed. A destructive capability also needs its surfaceExposure entry.
   * Listing grants nothing: resolveExecutionContext still authorizes every call.
   */
  readonly discoverProtected?: (
    definition: CapabilityDefinition<unknown, unknown>,
  ) => boolean | Promise<boolean>;
  readonly deadlineMs?: number;
  // Largest single inbound message. A larger message closes the connection.
  readonly maxMessageBytes?: number;
  readonly toolName?: (definition: CapabilityDefinition<unknown, unknown>) => string;
  readonly onToolFailure?: (failure: McpToolFailure) => void | Promise<void>;
  readonly serverInfo?: McpServerInfo;
  readonly instructions?: string;
  // Adds a send_feedback tool that posts to the application's own feedback service. It is not a
  // capability, so the discovery rules do not apply to it.
  readonly feedback?: FeedbackOptions | Feedback;
  // 'serve' (default) answers clients that open with the 2025 initialize handshake; 'reject'
  // accepts only 2026-07-28 envelope clients.
  readonly legacy?: 'serve' | 'reject';
  // Default to the process's stdin and stdout.
  readonly input?: Readable;
  readonly output?: Writable;
  // Out-of-band transport and protocol errors. Never written to the output stream; ignored by
  // default. A throwing hook is ignored.
  readonly onError?: (error: Error) => void;
};

export interface McpStdioServer {
  // Settles once the connection has ended: input closed, output failed, or close() called.
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

class ObservedStdioTransport extends StdioServerTransport {
  readonly closed: Promise<void>;
  #settle: () => void = (): void => undefined;
  readonly #ownsStdin: boolean;

  constructor(input: Readable | undefined, output: Writable | undefined, maxBufferSize: number) {
    super(input, output, { maxBufferSize });
    this.#ownsStdin = input === undefined;
    this.closed = new Promise<void>((resolve: () => void): void => {
      this.#settle = resolve;
    });
  }

  override async close(): Promise<void> {
    try {
      await super.close();
    } finally {
      // A paused process stdin still holds the event loop open. When this entry owns it, release
      // it so the process can exit once the connection is over, even if the client keeps the
      // pipe open (for example after an oversized message closed the connection).
      if (this.#ownsStdin) process.stdin.destroy();
      this.#settle();
    }
  }
}

function validateMaxMessageBytes(value: number = DEFAULT_MAX_MESSAGE_BYTES): number {
  if (!Number.isSafeInteger(value) || value < 1024 || value > MAX_MESSAGE_BYTES) {
    throw new RangeError('maxMessageBytes must be between 1024 and 16777216');
  }
  return value;
}

function stdioConnectionPolicy(options: McpStdioOptions): McpConnectionPolicy {
  return {
    discover: async (candidate: CapabilityDefinition<unknown, unknown>): Promise<boolean> =>
      isPublicRead(candidate)
        ? ((await options.canDiscover?.(candidate)) ?? true)
        : (await options.discoverProtected?.(candidate)) === true,
    resolveExecutionContext: async (): Promise<McpExecutionContext> =>
      await options.resolveExecutionContext(),
  };
}

/**
 * Serves the registry's MCP tools over stdio until the input ends. Discovery is evaluated once per
 * connection; every call still rechecks destructive exposure and authorization.
 */
export function serveMcpStdio(
  registry: CapabilityRegistry,
  options: McpStdioOptions,
): McpStdioServer {
  if (typeof options?.resolveExecutionContext !== 'function') {
    throw new TypeError('serveMcpStdio requires resolveExecutionContext');
  }
  if (options.legacy !== undefined && options.legacy !== 'serve' && options.legacy !== 'reject') {
    throw new TypeError("legacy must be 'serve' or 'reject'");
  }
  createCapabilitySurfaceMap(registry.definitions);
  const toolNames: ReadonlyMap<string, string> = resolveToolNames(registry, options);
  const projection: McpProjection = {
    deadlineMs: validateDeadline(options.deadlineMs),
    toolNames,
    ...validateServerIdentity(options.serverInfo, options.instructions),
    ...resolveFeedback(options.feedback, toolNames, options.instructions),
    ...(options.surfaceExposure === undefined ? {} : { surfaceExposure: options.surfaceExposure }),
    ...(options.onToolFailure === undefined ? {} : { onToolFailure: options.onToolFailure }),
  };
  const transport: ObservedStdioTransport = new ObservedStdioTransport(
    options.input,
    options.output,
    validateMaxMessageBytes(options.maxMessageBytes),
  );
  const policy: McpConnectionPolicy = stdioConnectionPolicy(options);
  const onError: ((error: Error) => void) | undefined = options.onError;
  const handle: StdioServerHandle = serveStdio(
    async (): Promise<McpServer> => await buildMcpServer(registry, projection, policy),
    {
      transport,
      legacy: options.legacy ?? 'serve',
      onerror: (error: Error): void => {
        try {
          onError?.(error);
        } catch {
          // Reporting only; it must not affect the connection.
        }
      },
    },
  );
  return {
    closed: transport.closed,
    close: async (): Promise<void> => {
      await handle.close();
      await transport.close();
    },
  };
}

export type { McpExecutionContext, McpServerInfo, McpToolFailure } from './mcp-core.js';
