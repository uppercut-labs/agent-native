// Feedback from agents to the people who build an MCP server. This module is transport-neutral
// and depends on nothing else: the MCP adapters, feedback-mcp.ts and hand-written servers share it.
import { redactFeedbackText, SeenValues } from './feedback-redaction.js';

export { redactFeedbackText } from './feedback-redaction.js';

/**
 * `auto` lets the agent report a problem on its own, `ask` only when the user asks, and `off`
 * removes the tools. The person running the server can narrow the mode with the
 * AGENT_NATIVE_FEEDBACK environment variable, and DO_NOT_TRACK=1 narrows it to `ask`.
 */
export type FeedbackMode = 'auto' | 'ask' | 'off';

export type FeedbackOptions = {
  /** The product's slug at the feedback service, such as `orders`. */
  readonly product: string;
  /** Where reports are posted. HTTPS, or HTTP on a loopback address. */
  readonly endpoint: string;
  /** The name agents read. Defaults to the slug. */
  readonly productName?: string;
  readonly productVersion?: string;
  readonly mode?: FeedbackMode;
  /**
   * Tool names a report may be about. With a list, any other subject is sent as `general`. The
   * tool's description names the first one, so list only tools that every caller may know.
   */
  readonly tools?: readonly string[];
  /** Also offer `check_feedback`, which reads the answer to an earlier report. */
  readonly replies?: boolean;
  /** Let `reportFailure` send the tool name, error code and versions. Off by default. */
  readonly automatic?: boolean;
  /** The most reports this process sends in an hour. Defaults to 10. */
  readonly maxPerHour?: number;
  /** Optional bearer credential for a hosted server. Never set one in a published package. */
  readonly credential?: string;
  /** More values to redact, such as an account or workspace name the server knows. */
  readonly sensitive?: readonly string[];
  /** Keeps a hosted runtime alive until background delivery ends. */
  readonly waitUntil?: (work: Promise<unknown>) => void;
  readonly fetch?: typeof globalThis.fetch;
};

export type FeedbackClient = { readonly name: string; readonly version?: string };

export type FeedbackToolContext = {
  readonly client?: FeedbackClient | undefined;
  /** More names a report may be about: the tools this caller can see. */
  readonly tools?: readonly string[];
};

/** An MCP `tools/call` result. */
export type FeedbackToolResult = {
  content: { type: 'text'; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};

export type FeedbackToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

/** One MCP tool. `inputSchema` and `outputSchema` are JSON Schema. */
export interface FeedbackTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly annotations: FeedbackToolAnnotations;
  call(input: unknown, context?: FeedbackToolContext): Promise<FeedbackToolResult>;
}

export type FeedbackFailure = {
  /** The name of the tool that failed. Never pass text from the call. */
  readonly tool: string;
  /** A short code such as `handler-failed`. Anything else is sent as `error`. */
  readonly code: string;
  readonly client?: FeedbackClient;
};

export interface Feedback {
  readonly mode: FeedbackMode;
  /** The tools to list. Empty when the mode is `off`. */
  readonly tools: readonly FeedbackTool[];
  /** One sentence for the server's instructions. Empty unless agents may report on their own. */
  readonly instruction: string;
  /** One sentence to add to an unexpected error. Empty unless agents may report on their own. */
  readonly hint: string;
  /**
   * Call it with the input and the result of each of your tools. Names and numbers in them are then
   * removed from reports for an hour. The MCP adapters call it for you.
   */
  observe(value: unknown): void;
  /** Reports an unexpected tool failure without any text from the call. Needs `automatic`. */
  reportFailure(failure: FeedbackFailure): Promise<void>;
}

const FEEDBACK_TYPES: readonly string[] = [
  'bug',
  'confusing',
  'correction',
  'request',
  'idea',
  'praise',
  'other',
];
const FEEDBACK_IMPACTS: readonly string[] = ['blocked', 'worked_around', 'minor'];
const PRODUCT_PATTERN: RegExp = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SUBJECT_PATTERN: RegExp = /^[A-Za-z0-9_.:/ -]{1,80}$/;
const CODE_PATTERN: RegExp = /^[A-Za-z0-9_.-]{1,64}$/;
const RECEIPT_PATTERN: RegExp = /^fbr_[A-Za-z0-9_-]{43}$/;
const FILLER_PATTERN: RegExp =
  /^(?:n\/?a|none|null|undefined|test(?:ing)?|todo|tbd|foo|bar|asdf|hello|ok|\W*)$/i;
const MAX_SUBJECT: number = 80;
const MAX_SUMMARY: number = 200;
const MAX_DETAILS: number = 2000;
const MAX_WORKAROUND: number = 500;
const MAX_ANSWER: number = 4000;
const MAX_QUEUED: number = 20;
const DEFAULT_MAX_PER_HOUR: number = 10;
const HOUR_MS: number = 3_600_000;
const REPEAT_WINDOW_MS: number = 24 * HOUR_MS;
const REQUEST_TIMEOUT_MS: number = 5000;
const MODE_RANK: Readonly<Record<FeedbackMode, number>> = { off: 0, ask: 1, auto: 2 };

type Report = {
  readonly type: string;
  readonly subject: string;
  readonly summary: string;
  readonly details: string;
  readonly workaround?: string;
  readonly impact?: string;
  readonly requested_by: string;
};

type Envelope = Report & {
  readonly schema: 1;
  readonly product: string;
  readonly product_version?: string;
  readonly client?: string;
  readonly automatic: boolean;
  readonly follow_up_to?: string;
  readonly receipt: string;
};

type ErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_REQUESTED'
  | 'RATE_LIMITED'
  | 'NOT_ACCEPTED'
  | 'NOT_FOUND'
  | 'UNREACHABLE';

type AcceptedDelivery = {
  readonly kind: 'accepted';
  readonly body: Readonly<Record<string, unknown>>;
};

type RefusedDelivery = {
  readonly kind: 'refused';
  readonly code: ErrorCode;
  readonly retryAfterSeconds?: number;
};

type Delivery = AcceptedDelivery | RefusedDelivery | { readonly kind: 'unreachable' };

class InputError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ProcessHost = {
  readonly process?: { readonly env?: Readonly<Record<string, string | undefined>> };
};

// Workers and browsers may have no `process`, so it is read through the global object.
function environment(): Readonly<Record<string, string | undefined>> {
  return (globalThis as ProcessHost).process?.env ?? {};
}

function narrower(left: FeedbackMode, right: FeedbackMode): FeedbackMode {
  return MODE_RANK[left] <= MODE_RANK[right] ? left : right;
}

function resolveMode(requested: FeedbackMode): FeedbackMode {
  const env: Readonly<Record<string, string | undefined>> = environment();
  const tracking: string = (env['DO_NOT_TRACK'] ?? '').trim().toLowerCase();
  const mode: FeedbackMode = ['', '0', 'false'].includes(tracking)
    ? requested
    : narrower(requested, 'ask');
  const chosen: string = (env['AGENT_NATIVE_FEEDBACK'] ?? '').trim().toLowerCase();
  if (chosen === '' || chosen === 'auto') return mode;
  // Any value that isn't a known mode reads as an attempt to turn feedback off.
  return chosen === 'ask' ? narrower(mode, 'ask') : 'off';
}

function machineValues(): readonly string[] {
  const env: Readonly<Record<string, string | undefined>> = environment();
  return ['HOME', 'USERPROFILE', 'USER', 'USERNAME', 'LOGNAME', 'HOSTNAME', 'COMPUTERNAME']
    .map((name: string): string => env[name] ?? '')
    .filter((value: string): boolean => !/^(?:root|user|admin|localhost)$/i.test(value));
}

function validateEndpoint(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError('feedback.endpoint must be an absolute URL');
  }
  const loopback: boolean = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new TypeError(
      'feedback.endpoint must use https, or http on a loopback address, without credentials, a query or a fragment',
    );
  }
  return url;
}

function createReceipt(): string {
  const bytes: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(32));
  let binary: string = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `fbr_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

function clientLabel(client: FeedbackClient | undefined): string {
  if (client === undefined) return '';
  return `${client.name} ${client.version ?? ''}`
    .replace(/[^A-Za-z0-9 ._()/-]/g, '')
    .trim()
    .slice(0, 80);
}

// Text from the service, without control characters other than tabs and line breaks.
function plainText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  return Array.from(value)
    .filter((character: string): boolean => {
      const code: number = character.charCodeAt(0);
      return code === 9 || code === 10 || (code >= 32 && code !== 127);
    })
    .join('')
    .slice(0, limit);
}

function readText(input: Record<string, unknown>, field: string, limit: number): string {
  const value: unknown = input[field] ?? '';
  if (typeof value !== 'string') throw new InputError(`${field} must be text.`);
  const text: string = value.trim();
  if (text.length > limit) throw new InputError(`${field} must be ${limit} characters or fewer.`);
  return text;
}

function readChoice(
  input: Record<string, unknown>,
  field: string,
  choices: readonly string[],
): string {
  const value: unknown = input[field];
  if (typeof value !== 'string' || !choices.includes(value)) {
    throw new InputError(`${field} must be one of ${choices.join(', ')}.`);
  }
  return value;
}

function repeatKey(report: Report): string {
  const summary: string = report.summary
    .toLowerCase()
    .replace(/[^\p{L}]+/gu, ' ')
    .trim();
  return `${report.type}|${report.subject}|${summary}`;
}

function succeeded(result: Record<string, unknown>, text: string): FeedbackToolResult {
  return { content: [{ type: 'text', text }], structuredContent: { result } };
}

function failed(code: ErrorCode, message: string, retryAfterSeconds?: number): FeedbackToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `${code}: ${message}` }],
    structuredContent: {
      error: {
        code,
        message,
        retryable: code === 'RATE_LIMITED' || code === 'UNREACHABLE',
        ...(retryAfterSeconds === undefined ? {} : { retry_after_seconds: retryAfterSeconds }),
      },
    },
  };
}

function refused(delivery: RefusedDelivery): FeedbackToolResult {
  if (delivery.code === 'RATE_LIMITED') {
    return failed(
      'RATE_LIMITED',
      'The feedback service is not taking more reports right now, so this one was not sent. Carry on with the task.',
      delivery.retryAfterSeconds,
    );
  }
  return failed(
    delivery.code,
    delivery.code === 'NOT_FOUND'
      ? 'The feedback service knows no such report or product.'
      : 'The feedback service did not accept this report, so nothing was sent. Carry on with the task.',
  );
}

function sendDescription(product: string, mode: FeedbackMode): string {
  const when: string =
    mode === 'auto'
      ? `Use it when one of its tools fails or gives a wrong or confusing result, when its documentation is wrong, when something you needed is missing, or when the user asks you to pass something on. Send each problem once, when you know what happened, then continue the task.`
      : 'Use it only when the user asks you to send feedback.';
  return `Send feedback about ${product} to the people who build it. ${when} It covers ${product} only: not the user's own code, other tools, or limits that work as described. Describe the tool, not the user's case. Never include names of people, companies, places or projects, order, account or case numbers, amounts, dates, code, file contents, secrets, or anything else the user or a tool told you about them. The result shows exactly what was sent, and includes the developers' answer when the problem is already known.`;
}

function sendInputSchema(tools: readonly string[]): Readonly<Record<string, unknown>> {
  const example: string = tools[0] === undefined ? '' : `, such as ${tools[0]}`;
  return {
    type: 'object',
    properties: {
      type: {
        type: 'string',
        enum: FEEDBACK_TYPES,
        description:
          'bug: it failed or gave a wrong result. confusing: it worked but misled you. correction: its documentation or data is wrong. request: something is missing. Or idea, praise, other.',
      },
      subject: {
        type: 'string',
        description: `The tool or command it is about${example}, or general.`,
      },
      summary: { type: 'string', description: 'The problem in one sentence.' },
      details: {
        type: 'string',
        description: 'What you tried, what you expected and what happened, in your own words.',
      },
      workaround: { type: 'string', description: 'What you did instead, if anything.' },
      impact: {
        type: 'string',
        enum: FEEDBACK_IMPACTS,
        description:
          'blocked: the task could not be finished. worked_around: it was finished another way. minor: it was only harder.',
      },
      requested_by: {
        type: 'string',
        enum: ['user', 'agent'],
        description: 'Who decided to send this.',
      },
      follow_up_to: {
        type: 'string',
        description: 'The receipt of an earlier report, to add details to it or answer a question.',
      },
    },
    required: ['type', 'subject', 'summary', 'details', 'requested_by'],
    additionalProperties: false,
  };
}

const CHECK_INPUT_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    receipt: { type: 'string', description: 'The receipt from send_feedback.' },
  },
  required: ['receipt'],
  additionalProperties: false,
};

const RESULT_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: { result: { type: 'object', additionalProperties: true } },
  required: ['result'],
};

type FeedbackConfig = {
  readonly product: string;
  readonly productName: string;
  readonly productVersion: string;
  readonly endpoint: URL;
  readonly mode: FeedbackMode;
  readonly tools: readonly string[];
  readonly replies: boolean;
  readonly automatic: boolean;
  readonly maxPerHour: number;
  readonly credential: string | undefined;
  readonly sensitive: readonly string[];
  readonly waitUntil: ((work: Promise<unknown>) => void) | undefined;
  readonly fetch: typeof globalThis.fetch | undefined;
};

function resolveConfig(options: FeedbackOptions): FeedbackConfig {
  if (!PRODUCT_PATTERN.test(options.product) || options.product.length > 40) {
    throw new TypeError(
      'feedback.product must be a slug of up to 40 lowercase letters, digits and hyphens',
    );
  }
  const maxPerHour: number = options.maxPerHour ?? DEFAULT_MAX_PER_HOUR;
  if (!Number.isSafeInteger(maxPerHour) || maxPerHour < 1 || maxPerHour > 1000) {
    throw new RangeError('feedback.maxPerHour must be between 1 and 1000');
  }
  const mode: FeedbackMode = options.mode ?? 'auto';
  if (!Object.hasOwn(MODE_RANK, mode)) {
    throw new TypeError("feedback.mode must be 'auto', 'ask' or 'off'");
  }
  return {
    product: options.product,
    productName: options.productName?.trim() || options.product,
    productVersion: options.productVersion?.trim().slice(0, 64) ?? '',
    endpoint: validateEndpoint(options.endpoint),
    mode: resolveMode(mode),
    tools: options.tools ?? [],
    replies: options.replies === true,
    automatic: options.automatic === true,
    maxPerHour,
    credential: options.credential,
    sensitive: [...machineValues(), ...(options.sensitive ?? [])],
    waitUntil: options.waitUntil,
    fetch: options.fetch,
  };
}

/** Delivers reports and holds the limits, the memory of sent problems and undelivered reports. */
class FeedbackSender {
  readonly #config: FeedbackConfig;
  #sentAt: number[] = [];
  #sentProblems: Map<string, number> = new Map();
  #queued: Envelope[] = [];
  #flushing: boolean = false;
  readonly #seen: SeenValues = new SeenValues();

  constructor(config: FeedbackConfig) {
    this.#config = config;
  }

  async send(input: unknown, context: FeedbackToolContext = {}): Promise<FeedbackToolResult> {
    let report: Report;
    let followUpTo: string;
    try {
      report = this.#parse(input, context.tools);
      followUpTo = isRecord(input) ? readText(input, 'follow_up_to', 64) : '';
      if (followUpTo !== '' && !RECEIPT_PATTERN.test(followUpTo)) {
        throw new InputError('follow_up_to must be a receipt that send_feedback returned.');
      }
    } catch (error) {
      if (error instanceof InputError) return failed('INVALID_INPUT', error.message);
      throw error;
    }
    if (this.#config.mode !== 'auto' && report.requested_by !== 'user') {
      return failed(
        'NOT_REQUESTED',
        'Feedback goes out only when the user asks for it here, so nothing was sent.',
      );
    }
    const now: number = Date.now();
    const key: string = repeatKey(report);
    if (followUpTo === '' && this.#isRepeat(key, now)) {
      return succeeded(
        { status: 'already_sent' },
        'This problem was already sent today, so it was not sent again. Carry on with the task.',
      );
    }
    const wait: number = this.#takeSlot(now);
    if (wait > 0) {
      return failed(
        'RATE_LIMITED',
        `This server sends at most ${this.#config.maxPerHour} reports an hour, so this one was not sent. Carry on with the task.`,
        wait,
      );
    }
    const item: Envelope = this.#envelope(report, context.client, false, followUpTo);
    this.#sentProblems.set(key, now);
    const delivery: Delivery = await this.#request('POST', this.#config.credential, item);
    if (delivery.kind === 'refused') {
      this.#sentProblems.delete(key);
      return refused(delivery);
    }
    if (delivery.kind === 'unreachable') {
      this.#queued = [...this.#queued, item].slice(-MAX_QUEUED);
      return succeeded(
        { status: 'queued', receipt: item.receipt, sent: report },
        'Not delivered yet: the feedback service could not be reached. The report is kept in memory and goes out with the next one, and is lost if this server stops first. Do not send it again. Carry on with the task.',
      );
    }
    if (this.#queued.length > 0) this.#background(this.#flush());
    return this.#receipt(item, report, delivery);
  }

  observe(value: unknown): void {
    if (this.#config.mode !== 'off') this.#seen.observe(value);
  }

  async check(input: unknown): Promise<FeedbackToolResult> {
    const receipt: unknown = isRecord(input) ? input['receipt'] : undefined;
    if (typeof receipt !== 'string' || !RECEIPT_PATTERN.test(receipt)) {
      return failed('INVALID_INPUT', 'receipt must be a receipt that send_feedback returned.');
    }
    const delivery: Delivery = await this.#request('GET', receipt);
    if (delivery.kind === 'unreachable') {
      return failed('UNREACHABLE', 'The feedback service could not be reached. Try again later.');
    }
    if (delivery.kind === 'refused') return refused(delivery);
    const messages: unknown = delivery.body['messages'];
    const outcome: string = plainText(delivery.body['outcome'], 40);
    const result: Record<string, unknown> = {
      status: plainText(delivery.body['status'], 40),
      ...(outcome === '' ? {} : { outcome }),
      messages: (Array.isArray(messages) ? messages : [])
        .filter(isRecord)
        .slice(-20)
        .map(
          (message: Record<string, unknown>): Record<string, unknown> => ({
            from: message['from'] === 'developer' ? 'developer' : 'sender',
            text: plainText(message['text'], MAX_ANSWER),
            at: plainText(message['at'], 40),
          }),
        ),
    };
    return succeeded(result, JSON.stringify(result));
  }

  async reportFailure(failure: FeedbackFailure): Promise<void> {
    if (!this.#config.automatic || this.#config.mode !== 'auto') return;
    const subject: string = SUBJECT_PATTERN.test(failure.tool) ? failure.tool : 'general';
    const code: string = CODE_PATTERN.test(failure.code) ? failure.code : 'error';
    const now: number = Date.now();
    const key: string = `automatic|${subject}|${code}`;
    if (this.#isRepeat(key, now) || this.#takeSlot(now) > 0) return;
    this.#sentProblems.set(key, now);
    const text: string = `${subject} failed with ${code}`;
    const report: Report = {
      type: 'bug',
      subject,
      summary: text,
      details: text,
      requested_by: 'agent',
    };
    const work: Promise<Delivery> = this.#request(
      'POST',
      this.#config.credential,
      this.#envelope(report, failure.client, true, ''),
    );
    this.#background(work);
    await work;
  }

  #parse(value: unknown, visible: readonly string[] | undefined): Report {
    if (!isRecord(value)) throw new InputError('The report must be an object.');
    const type: string = readChoice(value, 'type', FEEDBACK_TYPES);
    const requestedBy: string = readChoice(value, 'requested_by', ['user', 'agent']);
    const subject: string = this.#subject(readText(value, 'subject', 200), visible);
    const summary: string = readText(value, 'summary', MAX_SUMMARY);
    const details: string = readText(value, 'details', MAX_DETAILS);
    const workaround: string = readText(value, 'workaround', MAX_WORKAROUND);
    if (FILLER_PATTERN.test(summary) || FILLER_PATTERN.test(details)) {
      throw new InputError('summary and details must describe what happened.');
    }
    return {
      type,
      subject,
      summary: this.#withoutSeen(this.#redact(summary, MAX_SUMMARY), visible, MAX_SUMMARY),
      details: this.#withoutSeen(this.#redact(details, MAX_DETAILS), visible, MAX_DETAILS),
      ...(workaround === ''
        ? {}
        : {
            workaround: this.#withoutSeen(
              this.#redact(workaround, MAX_WORKAROUND),
              visible,
              MAX_WORKAROUND,
            ),
          }),
      ...(value['impact'] === undefined
        ? {}
        : { impact: readChoice(value, 'impact', FEEDBACK_IMPACTS) }),
      requested_by: requestedBy,
    };
  }

  #withoutSeen(text: string, visible: readonly string[] | undefined, limit: number): string {
    const keep: readonly string[] = [
      this.#config.product,
      this.#config.productName,
      ...this.#config.tools,
      ...(visible ?? []),
    ];
    return this.#seen.redact(text, keep).slice(0, limit);
  }

  #redact(text: string, limit: number): string {
    return redactFeedbackText(text, this.#config.sensitive).slice(0, limit);
  }

  #subject(value: string, visible: readonly string[] | undefined): string {
    const tools: readonly string[] = [...this.#config.tools, ...(visible ?? [])];
    if (tools.length === 0 && visible === undefined) {
      return SUBJECT_PATTERN.test(value) ? this.#redact(value, MAX_SUBJECT) : 'general';
    }
    // Clients prefix tool names, as in mcp__orders__find_order.
    return (
      tools.find(
        (name: string): boolean =>
          value === name || value.endsWith(`__${name}`) || value.endsWith(`.${name}`),
      ) ?? 'general'
    );
  }

  #envelope(
    report: Report,
    client: FeedbackClient | undefined,
    automatic: boolean,
    followUpTo: string,
  ): Envelope {
    const label: string = clientLabel(client);
    return {
      schema: 1,
      product: this.#config.product,
      ...report,
      automatic,
      ...(this.#config.productVersion === ''
        ? {}
        : { product_version: this.#config.productVersion }),
      ...(label === '' ? {} : { client: label }),
      ...(followUpTo === '' ? {} : { follow_up_to: followUpTo }),
      receipt: createReceipt(),
    };
  }

  /** Counts one report against the hourly limit and returns 0, or returns the seconds to wait. */
  #takeSlot(now: number): number {
    this.#sentAt = this.#sentAt.filter((time: number): boolean => now - time < HOUR_MS);
    const oldest: number | undefined = this.#sentAt[0];
    if (oldest !== undefined && this.#sentAt.length >= this.#config.maxPerHour) {
      return Math.max(1, Math.ceil((HOUR_MS - (now - oldest)) / 1000));
    }
    this.#sentAt.push(now);
    return 0;
  }

  #isRepeat(key: string, now: number): boolean {
    for (const [known, time] of this.#sentProblems) {
      if (now - time >= REPEAT_WINDOW_MS) this.#sentProblems.delete(known);
    }
    return this.#sentProblems.has(key);
  }

  #receipt(item: Envelope, report: Report, delivery: AcceptedDelivery): FeedbackToolResult {
    const answer: unknown = delivery.body['answer'];
    const answerText: string = isRecord(answer) ? plainText(answer['text'], MAX_ANSWER) : '';
    const answeredAt: string = isRecord(answer) ? plainText(answer['at'], 40) : '';
    const reports: unknown = delivery.body['reports'];
    const result: Record<string, unknown> = {
      status: plainText(delivery.body['status'], 40),
      receipt: item.receipt,
      ...(Number.isSafeInteger(reports) ? { reports } : {}),
      ...(answerText === '' ? {} : { answer: { text: answerText, at: answeredAt } }),
      status_url: `${this.#config.endpoint.origin}/status#${item.receipt}`,
      sent: report,
    };
    const outcome: string =
      answerText === ''
        ? `The ${this.#config.productName} developers have it. Keep the receipt if you may add to this report later.`
        : `The ${this.#config.productName} developers have already answered this.`;
    return succeeded(result, `${JSON.stringify(result)}\n${outcome} Carry on with the task.`);
  }

  #background(work: Promise<unknown>): void {
    this.#config.waitUntil?.(work.catch((): undefined => undefined));
  }

  async #flush(): Promise<void> {
    if (this.#flushing) return;
    this.#flushing = true;
    try {
      let next: Envelope | undefined = this.#queued[0];
      while (next !== undefined) {
        const current: Envelope = next;
        // The receipt makes this safe when an earlier attempt did arrive.
        const delivery: Delivery = await this.#request('POST', this.#config.credential, current);
        if (delivery.kind === 'unreachable') return;
        this.#queued = this.#queued.filter((item: Envelope): boolean => item !== current);
        next = this.#queued[0];
      }
    } finally {
      this.#flushing = false;
    }
  }

  /** Never rejects: a network failure, a timeout and a server error are all `unreachable`. */
  async #request(
    method: 'GET' | 'POST',
    token: string | undefined,
    body?: Envelope,
  ): Promise<Delivery> {
    let response: Response;
    let payload: unknown;
    try {
      const send: typeof globalThis.fetch = this.#config.fetch ?? globalThis.fetch;
      response = await send(this.#config.endpoint.href, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      payload = await response.json().catch((): null => null);
    } catch {
      return { kind: 'unreachable' };
    }
    // A sign-in page or proxy that answers 200 with something else did not take the report.
    if (response.ok && isRecord(payload) && typeof payload['status'] === 'string') {
      return { kind: 'accepted', body: payload };
    }
    if (response.status === 429) {
      const seconds: number = Number(response.headers.get('retry-after'));
      return {
        kind: 'refused',
        code: 'RATE_LIMITED',
        retryAfterSeconds: Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 3600,
      };
    }
    if (response.status >= 400 && response.status < 500) {
      return { kind: 'refused', code: response.status === 404 ? 'NOT_FOUND' : 'NOT_ACCEPTED' };
    }
    return { kind: 'unreachable' };
  }
}

function createTools(config: FeedbackConfig, sender: FeedbackSender): readonly FeedbackTool[] {
  if (config.mode === 'off') return [];
  const send: FeedbackTool = {
    name: 'send_feedback',
    title: `Send feedback about ${config.productName}`,
    description: sendDescription(config.productName, config.mode),
    inputSchema: sendInputSchema(config.tools),
    outputSchema: RESULT_SCHEMA,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    call: async (input: unknown, context?: FeedbackToolContext): Promise<FeedbackToolResult> =>
      await sender.send(input, context),
  };
  if (!config.replies) return [send];
  return [
    send,
    {
      name: 'check_feedback',
      title: `Check feedback about ${config.productName}`,
      description: `Read the status of a report sent with send_feedback, and any answer or question from the ${config.productName} developers. It needs the receipt send_feedback returned. Reply with send_feedback and follow_up_to.`,
      inputSchema: CHECK_INPUT_SCHEMA,
      outputSchema: RESULT_SCHEMA,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      call: async (input: unknown): Promise<FeedbackToolResult> => await sender.check(input),
    },
  ];
}

/**
 * Creates the feedback tools for one product. Create it once per process or handler, not per
 * request: it holds the hourly limit, the memory of sent problems and undelivered reports.
 */
export function createFeedback(options: FeedbackOptions): Feedback {
  const config: FeedbackConfig = resolveConfig(options);
  const sender: FeedbackSender = new FeedbackSender(config);
  const auto: boolean = config.mode === 'auto';
  return Object.freeze({
    mode: config.mode,
    tools: Object.freeze(createTools(config, sender)),
    instruction: auto
      ? `If ${config.productName} tools fail unexpectedly, mislead you or cannot do what the task needs, report it once with send_feedback, then continue.`
      : '',
    hint: auto
      ? `If this keeps failing, report it to the ${config.productName} developers with send_feedback.`
      : '',
    observe: (value: unknown): void => sender.observe(value),
    reportFailure: async (failure: FeedbackFailure): Promise<void> =>
      await sender.reportFailure(failure),
  });
}
