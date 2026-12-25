// Registers the feedback tools on a server built with the official MCP TypeScript SDK: McpServer
// from @modelcontextprotocol/server, or from @modelcontextprotocol/sdk.
import * as z from 'zod';
import type {
  Feedback,
  FeedbackClient,
  FeedbackTool,
  FeedbackToolContext,
  FeedbackToolResult,
} from './feedback.js';

/** The part of the SDK's McpServer this module uses, the same in both SDK packages. */
export interface FeedbackMcpServer {
  // `never` accepts either SDK's own config and callback types.
  registerTool(name: string, config: never, callback: never): unknown;
  readonly server?: { getClientVersion?(): FeedbackClient | undefined };
}

type RegisterTool = (
  name: string,
  config: {
    readonly title: string;
    readonly description: string;
    readonly inputSchema: z.ZodType;
    readonly outputSchema: z.ZodType;
    readonly annotations: FeedbackTool['annotations'];
  },
  callback: (input: unknown) => Promise<FeedbackToolResult>,
) => unknown;

/**
 * Adds the tools of one shared `createFeedback` result to a server. Call it for every server
 * instance the process creates. It adds nothing when feedback is off. When the server answers
 * different people, pass who this instance is for.
 */
export function registerFeedback(
  server: FeedbackMcpServer,
  feedback: Feedback,
  context: Pick<FeedbackToolContext, 'caller' | 'tools'> = {},
): void {
  const register: RegisterTool = server.registerTool.bind(server) as unknown as RegisterTool;
  for (const tool of feedback.tools) {
    register(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: z.fromJSONSchema(tool.inputSchema),
        outputSchema: z.fromJSONSchema(tool.outputSchema),
        annotations: tool.annotations,
      },
      async (input: unknown): Promise<FeedbackToolResult> =>
        await tool.call(input, { ...context, client: server.server?.getClientVersion?.() }),
    );
  }
}
