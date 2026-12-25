import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, test } from 'node:test';
import {
  Client,
  InMemoryTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { McpServer } from '@modelcontextprotocol/server';
import { fileURLToPath } from 'node:url';
import * as z from 'zod';
import { fromZod } from '../dist/adapters/zod.js';
import { createFeedback, redactFeedbackText } from '../dist/feedback.js';
import { registerFeedback } from '../dist/feedback-mcp.js';
import {
  bindCapability,
  CapabilityError,
  createCapabilityRegistry,
  defineCapability,
} from '../dist/index.js';
import { createMcpHandler } from '../dist/mcp.js';
import { serveMcpStdio } from '../dist/mcp-stdio.js';

const ENVIRONMENT = ['AGENT_NATIVE_FEEDBACK', 'DO_NOT_TRACK', 'USERNAME', 'USER'];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(ENVIRONMENT.map((name) => [name, process.env[name]]));
  for (const name of ENVIRONMENT) delete process.env[name];
});
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const PROBLEM = {
  type: 'request',
  subject: 'find_order',
  summary: 'There is no way to find an order by tracking number',
  details: 'I expected a tracking number filter. I paged through every order instead.',
  workaround: 'Listed all orders.',
  impact: 'worked_around',
  requested_by: 'agent',
};

// A feedback service that records requests and answers from a queue, then with `received`.
async function startService(replies = []) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({
      method: request.method,
      authorization: request.headers.authorization,
      body: body === '' ? undefined : JSON.parse(body),
    });
    const reply = replies.shift() ?? { status: 201, body: { status: 'received', reports: 1 } };
    response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
    response.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    requests,
    endpoint: `http://127.0.0.1:${server.address().port}/api/v1/reports`,
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

function ordersRegistry() {
  const find = defineCapability({
    identity: { namespace: 'orders', name: 'find', majorVersion: 1 },
    description: 'Find an order.',
    input: fromZod(z.object({ id: z.string() })),
    output: fromZod(z.object({ id: z.string() })),
    risk: 'read',
    access: { kind: 'public' },
  });
  return createCapabilityRegistry(
    [find],
    [
      bindCapability(find, {
        id: 'orders',
        targets: ['server'],
        execute: async ({ id }) => {
          if (id === 'broken') throw new Error('PRIVATE_ERROR_SENTINEL');
          if (id === 'refused') {
            throw new CapabilityError({
              code: 'FORBIDDEN',
              message: 'Ask Quillfeather for access.',
              details: { owner: 'Marrowick-55120' },
            });
          }
          return { id };
        },
      }),
    ],
  );
}

const toolName = () => 'find_order';

test('redaction removes credentials, addresses, paths and private values and keeps the sentence', () => {
  const cases = [
    ['Authorization: Bearer abc.def-123 failed', 'Authorization: Bearer [redacted] failed'],
    ['sent client_secret="s3cret value" twice', 'sent client_secret="[redacted]" twice'],
    ['password: hunter2, then retried', 'password: [redacted], then retried'],
    ['postgres://admin:pw@db.example.com/main', 'postgres://[redacted]@db.example.com/main'],
    ['key sk-abcdefgh12345678 was refused', 'key [redacted] was refused'],
    ['mail to ana@example.com bounced', 'mail to [redacted] bounced'],
    [
      'https://example.com/orders?id=42#top returned 500',
      'https://example.com/orders?[redacted] returned 500',
    ],
    ['opened C:\\Users\\Ana Lopez\\orders\\a.csv and failed', 'opened [redacted] and failed'],
    ['read /home/ana/orders.csv twice', 'read [redacted] twice'],
    ['id 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b', 'id [redacted]'],
    ['-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----', '[redacted]'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(redactFeedbackText(input), expected);
    assert.equal(redactFeedbackText(expected), expected, 'a second pass changes nothing');
  }
  assert.equal(redactFeedbackText('logged in as ana', ['ana']), 'logged in as [redacted]');
  // Ordinary technical text stays readable.
  for (const kept of [
    'GET /api/v1/orders returned 500 and max_tokens was ignored',
    'mcp__orders__find_order_by_customer_reference needs a filter',
    'the banana order and/or 3/10 of the list',
  ]) {
    assert.equal(redactFeedbackText(kept, ['ana']), kept);
  }
});

test('redaction stays fast on hostile input', () => {
  const started = performance.now();
  for (const text of ['/home/' + 'a/'.repeat(1000), 'a@'.repeat(1000), 'token'.repeat(400)]) {
    redactFeedbackText(text);
  }
  assert.ok(performance.now() - started < 500);
});

test('a report carries the fields, versions and a receipt, and the result shows what was sent', async () => {
  const service = await startService();
  try {
    const feedback = createFeedback({
      product: 'orders',
      productName: 'Orders',
      productVersion: '2.1.0',
      endpoint: service.endpoint,
      tools: ['find_order'],
      sensitive: ['Acme Robotics'],
    });
    const [send] = feedback.tools;
    const result = await send.call(
      {
        ...PROBLEM,
        subject: 'mcp__orders__find_order',
        details: 'Sent token=abc123 while looking for the Acme Robotics order.',
      },
      { client: { name: 'claude-code', version: '3.0.1' } },
    );
    assert.equal(result.isError, undefined);
    const [request] = service.requests;
    assert.equal(request.method, 'POST');
    assert.equal(request.authorization, undefined);
    const { receipt, ...body } = request.body;
    assert.match(receipt, /^fbr_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(body, {
      schema: 1,
      product: 'orders',
      product_version: '2.1.0',
      client: 'claude-code 3.0.1',
      automatic: false,
      ...PROBLEM,
      details: 'Sent token=[redacted] while looking for the [redacted] order.',
    });
    const sent = result.structuredContent.result;
    assert.equal(sent.status, 'received');
    assert.equal(sent.receipt, receipt);
    assert.equal(sent.status_url, `${service.origin}/status#${receipt}`);
    assert.equal(sent.sent.details, body.details);
  } finally {
    await service.close();
  }
});

test('an unknown subject is sent as general, so free text cannot travel in it', async () => {
  const service = await startService();
  try {
    const [send] = createFeedback({
      product: 'orders',
      endpoint: service.endpoint,
      tools: ['find_order'],
    }).tools;
    await send.call({ ...PROBLEM, subject: "the user's quarterly plan" });
    assert.equal(service.requests[0].body.subject, 'general');
  } finally {
    await service.close();
  }
});

test('invalid and filler reports are refused before anything is sent', async () => {
  const service = await startService();
  try {
    const [send] = createFeedback({ product: 'orders', endpoint: service.endpoint }).tools;
    for (const [input, message] of [
      [null, /must be an object/],
      [{ ...PROBLEM, type: 'complaint' }, /type must be one of/],
      [{ ...PROBLEM, summary: 'test' }, /must describe what happened/],
      [{ ...PROBLEM, details: ' ' }, /must describe what happened/],
      [{ ...PROBLEM, details: 'x'.repeat(2001) }, /2000 characters or fewer/],
      [{ ...PROBLEM, follow_up_to: 'nope' }, /must be a receipt/],
    ]) {
      const result = await send.call(input);
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent.error.code, 'INVALID_INPUT');
      assert.match(result.structuredContent.error.message, message);
    }
    assert.equal(service.requests.length, 0);
  } finally {
    await service.close();
  }
});

test('the same problem goes out once a day, and the hourly limit answers with a wait', async () => {
  const service = await startService();
  try {
    const [send] = createFeedback({
      product: 'orders',
      endpoint: service.endpoint,
      maxPerHour: 2,
    }).tools;
    await send.call(PROBLEM);
    const repeat = await send.call({ ...PROBLEM, summary: `${PROBLEM.summary.toUpperCase()}!` });
    assert.equal(repeat.structuredContent.result.status, 'already_sent');
    assert.equal(repeat.structuredContent.result.receipt, service.requests[0].body.receipt);
    await send.call({ ...PROBLEM, summary: 'Refunds are not listed' });
    const limited = await send.call({ ...PROBLEM, summary: 'Totals have no currency' });
    assert.equal(limited.structuredContent.error.code, 'RATE_LIMITED');
    assert.ok(limited.structuredContent.error.retry_after_seconds > 3000);
    assert.equal(service.requests.length, 2);
  } finally {
    await service.close();
  }
});

test('a known problem returns the answer, and a refusal is reported honestly', async () => {
  const service = await startService([
    {
      status: 200,
      body: {
        status: 'known',
        reports: 7,
        answer: { text: 'Use search_orders.\u0007', at: '2026-12-20T10:00:00.000Z' },
      },
    },
    { status: 429, headers: { 'retry-after': '120' }, body: { error: 'limit' } },
    { status: 403, body: { error: 'closed' } },
  ]);
  try {
    const [send] = createFeedback({ product: 'orders', endpoint: service.endpoint }).tools;
    const known = await send.call(PROBLEM);
    assert.deepEqual(known.structuredContent.result.answer, {
      text: 'Use search_orders.',
      at: '2026-12-20T10:00:00.000Z',
    });
    const limited = await send.call({ ...PROBLEM, summary: 'Second problem' });
    assert.equal(limited.structuredContent.error.retry_after_seconds, 120);
    const closed = await send.call({ ...PROBLEM, summary: 'Third problem' });
    assert.equal(closed.structuredContent.error.code, 'NOT_ACCEPTED');
  } finally {
    await service.close();
  }
});

test('an unreachable service queues the report and delivers it with the next one', async () => {
  const service = await startService([{ status: 503, body: 'down' }]);
  const pending = [];
  try {
    const [send] = createFeedback({
      product: 'orders',
      endpoint: service.endpoint,
      waitUntil: (work) => pending.push(work),
    }).tools;
    const queued = await send.call(PROBLEM);
    assert.equal(queued.isError, undefined);
    assert.equal(queued.structuredContent.result.status, 'queued');
    assert.match(queued.content[0].text, /^Not delivered yet/);
    await send.call({ ...PROBLEM, summary: 'Refunds are not listed' });
    await Promise.all(pending);
    const receipts = service.requests.map((request) => request.body.receipt);
    assert.equal(service.requests.length, 3);
    assert.equal(receipts[0], receipts[2], 'the retry keeps its receipt');
    assert.equal(receipts[0], queued.structuredContent.result.receipt);
  } finally {
    await service.close();
  }
});

test('a page that answers 200 with something else counts as not delivered', async () => {
  const service = await startService([{ status: 200, body: '<html>Sign in</html>' }]);
  try {
    const [send] = createFeedback({ product: 'orders', endpoint: service.endpoint }).tools;
    const result = await send.call(PROBLEM);
    assert.equal(result.structuredContent.result.status, 'queued');
  } finally {
    await service.close();
  }
});

test('the person running the server can narrow the mode, never widen it', async () => {
  const options = { product: 'orders', endpoint: 'https://feedback.example/api/v1/reports' };
  assert.equal(createFeedback(options).mode, 'auto');

  process.env.AGENT_NATIVE_FEEDBACK = 'off';
  const off = createFeedback(options);
  assert.deepEqual([off.mode, off.tools, off.instruction, off.hint], ['off', [], '', '']);

  process.env.AGENT_NATIVE_FEEDBACK = 'auto';
  assert.equal(createFeedback({ ...options, mode: 'ask' }).mode, 'ask');
  assert.equal(createFeedback({ ...options, mode: 'off' }).mode, 'off');

  delete process.env.AGENT_NATIVE_FEEDBACK;
  process.env.DO_NOT_TRACK = '1';
  const ask = createFeedback(options);
  assert.equal(ask.mode, 'ask');
  assert.match(ask.tools[0].description, /only when the user asks/);
  const refused = await ask.tools[0].call(PROBLEM);
  assert.equal(refused.structuredContent.error.code, 'NOT_REQUESTED');
});

test('options are checked when the server starts', () => {
  const valid = { product: 'orders', endpoint: 'https://feedback.example/api/v1/reports' };
  for (const [change, error] of [
    [{ product: 'My Orders' }, TypeError],
    [{ endpoint: 'http://feedback.example/reports' }, TypeError],
    [{ endpoint: 'https://user:pw@feedback.example/reports' }, TypeError],
    [{ endpoint: '/reports' }, TypeError],
    [{ maxPerHour: 0 }, RangeError],
    [{ mode: 'always' }, TypeError],
  ]) {
    assert.throws(() => createFeedback({ ...valid, ...change }), error);
  }
});

test('automatic failure reports are off by default and carry no text from the call', async () => {
  const service = await startService();
  try {
    const options = { product: 'orders', endpoint: service.endpoint, tools: ['find_order'] };
    await createFeedback(options).reportFailure({ tool: 'find_order', code: 'handler-failed' });
    assert.equal(service.requests.length, 0);

    const feedback = createFeedback({ ...options, automatic: true });
    await feedback.reportFailure({ tool: 'find_order', code: 'handler-failed' });
    await feedback.reportFailure({ tool: 'find_order', code: 'handler-failed' });
    await feedback.reportFailure({ tool: 'find_order', code: 'Error: no user "ana"' });
    assert.deepEqual(
      service.requests.map((request) => [request.body.automatic, request.body.summary]),
      [
        [true, 'find_order failed with handler-failed'],
        [true, 'find_order failed with error'],
      ],
    );
  } finally {
    await service.close();
  }
});

test('check_feedback is opt-in and reads the conversation with the receipt as the credential', async () => {
  const receipt = `fbr_${'a'.repeat(43)}`;
  const service = await startService([
    {
      status: 200,
      body: {
        status: 'triaged',
        messages: [
          { from: 'developer', text: 'Which version?', at: '2026-12-20T10:00:00.000Z' },
          { from: 'admin', text: 'x', at: 5 },
        ],
      },
    },
    { status: 404, body: { error: 'unknown' } },
  ]);
  try {
    const options = { product: 'orders', endpoint: service.endpoint };
    assert.deepEqual(
      createFeedback(options).tools.map((tool) => tool.name),
      ['send_feedback'],
    );
    const [, check] = createFeedback({ ...options, replies: true }).tools;
    assert.equal(check.annotations.readOnlyHint, true);
    const result = await check.call({ receipt });
    assert.deepEqual(service.requests[0], {
      method: 'GET',
      authorization: `Bearer ${receipt}`,
      body: undefined,
    });
    assert.deepEqual(result.structuredContent.result, {
      status: 'triaged',
      messages: [
        { from: 'developer', text: 'Which version?', at: '2026-12-20T10:00:00.000Z' },
        { from: 'sender', text: 'x', at: '' },
      ],
    });
    assert.equal((await check.call({ receipt })).structuredContent.error.code, 'NOT_FOUND');
    assert.equal(
      (await check.call({ receipt: 'x' })).structuredContent.error.code,
      'INVALID_INPUT',
    );
  } finally {
    await service.close();
  }
});

test('the HTTP adapter lists the tool, extends the instructions and hints only on unexpected errors', async () => {
  const service = await startService();
  const pending = [];
  const handler = createMcpHandler(ordersRegistry(), {
    toolName,
    instructions: 'Find orders with find_order.',
    feedback: {
      product: 'orders',
      productName: 'Orders',
      endpoint: service.endpoint,
      automatic: true,
      waitUntil: (work) => pending.push(work),
    },
  });
  const client = new Client({ name: 'feedback-test', version: '1.0.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('https://orders.example/mcp'), {
        fetch: async (input, init) => await handler(new Request(input, init)),
      }),
    );
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['find_order', 'send_feedback'],
    );
    assert.deepEqual(tools[1].annotations, {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
    assert.match(client.getInstructions(), /^Find orders with find_order\. If Orders tools fail/);

    const broken = await client.callTool({ name: 'find_order', arguments: { id: 'broken' } });
    assert.equal(broken.isError, true);
    assert.match(broken.content.at(-1).text, /report it to the Orders developers/);
    await Promise.all(pending);
    assert.equal(service.requests[0].body.summary, 'find_order failed with handler-failed');
    assert.doesNotMatch(JSON.stringify(service.requests), /PRIVATE_ERROR_SENTINEL/);

    const invalid = await client
      .callTool({ name: 'find_order', arguments: { id: 5 } })
      .catch((error) => ({ content: [{ text: error.message }] }));
    assert.doesNotMatch(JSON.stringify(invalid.content), /send_feedback/);

    await client.callTool({ name: 'find_order', arguments: { id: 'Quillfeather-88213' } });
    const sent = await client.callTool({
      name: 'send_feedback',
      arguments: { ...PROBLEM, details: 'It found nothing for Quillfeather-88213.' },
    });
    assert.equal(sent.structuredContent.result.status, 'received');
    assert.equal(service.requests.at(-1).body.subject, 'find_order');
    assert.equal(service.requests.at(-1).body.details, 'It found nothing for [redacted].');
  } finally {
    await client.close();
    await service.close();
  }
});

test('names and numbers that went through a tool are removed from a report', async () => {
  const service = await startService();
  const feedback = createFeedback({
    product: 'orders',
    productName: 'Orders',
    endpoint: service.endpoint,
    tools: ['find_order'],
  });
  const sent = async (details) => {
    const result = await feedback.tools[0].call({ ...PROBLEM, summary: details, details });
    return result.structuredContent.result.sent.details;
  };
  try {
    const text = 'find_order in Orders returned NaN for Marta Quillfeather, order 88213';
    assert.equal(await sent(text), text);
    feedback.observe({
      query: 'Marta Quillfeather',
      nested: [{ order: 88213, tool: 'find_order' }],
    });
    feedback.observe('NaN days for Orders');
    assert.equal(
      await sent(`${text}.`),
      'find_order in Orders returned NaN for [redacted], order [redacted].',
    );
    assert.equal(await sent("marta's lookup failed"), "[redacted]'s lookup failed");
    assert.doesNotMatch(JSON.stringify(service.requests.slice(1)), /marta|quillfeather|88213/i);
  } finally {
    await service.close();
  }
});

test('remembered words are limited and expire', async () => {
  const service = await startService();
  const feedback = createFeedback({ product: 'orders', endpoint: service.endpoint });
  const sent = async (details) => {
    const result = await feedback.tools[0].call({ ...PROBLEM, summary: details, details });
    return result.structuredContent.result.sent.details;
  };
  const now = Date.now;
  try {
    feedback.observe('Firstname');
    for (let index = 0; index < 5000; index += 1) feedback.observe(`Word${index + 1000}`);
    assert.equal(await sent('It failed for Firstname today'), 'It failed for Firstname today');
    assert.equal(await sent('It failed for Word5999 now'), 'It failed for [redacted] now');
    Date.now = () => now() + 3_600_001;
    assert.equal(await sent('It broke for Word5998 again'), 'It broke for Word5998 again');
  } finally {
    Date.now = now;
    await service.close();
  }
});

function shared(service, options = {}) {
  return createFeedback({
    product: 'orders',
    endpoint: service.endpoint,
    callers: 'many',
    maxPerHour: 60,
    ...options,
  });
}

test('a declared error is no reason to report, and its private details stay out of reports', async () => {
  const service = await startService();
  const pending = [];
  const handler = createMcpHandler(ordersRegistry(), {
    toolName,
    feedback: {
      product: 'orders',
      endpoint: service.endpoint,
      automatic: true,
      waitUntil: (work) => pending.push(work),
    },
  });
  const client = new Client({ name: 'feedback-test', version: '1.0.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('https://orders.example/mcp'), {
        fetch: async (input, init) => await handler(new Request(input, init)),
      }),
    );
    const refused = await client.callTool({ name: 'find_order', arguments: { id: 'refused' } });
    assert.equal(refused.content.length, 1);
    assert.equal(refused.structuredContent.error.code, 'FORBIDDEN');
    await Promise.all(pending);
    assert.equal(service.requests.length, 0);

    await client.callTool({
      name: 'send_feedback',
      arguments: { ...PROBLEM, details: 'FORBIDDEN: ask Quillfeather, owner Marrowick-55120.' },
    });
    assert.equal(
      service.requests.at(-1).body.details,
      'FORBIDDEN: ask [redacted], owner [redacted].',
    );
  } finally {
    await client.close();
    await service.close();
  }
});

test('what one caller looked up never shows in the result of another', async () => {
  const service = await startService();
  try {
    const feedback = shared(service);
    const [send] = feedback.tools;
    const guess = { ...PROBLEM, summary: 'It failed for Quillfeather', details: 'Was it 88213?' };
    feedback.observe({ query: 'Quillfeather 88213' }, { caller: 'ana' });
    feedback.observe({ query: 'Quillfeather 88213' });

    const other = await send.call(guess, { caller: 'ben' });
    assert.equal(other.structuredContent.result.status, 'received');
    assert.equal(other.structuredContent.result.sent.summary, guess.summary);

    // Anonymous callers share one memory: it cleans the report, and the result does not say so.
    const unknown = await send.call(guess);
    assert.equal(service.requests.at(-1).body.summary, 'It failed for [redacted]');
    assert.doesNotMatch(JSON.stringify(unknown), /Quillfeather|88213|\[redacted\]/);
    const again = await send.call(guess);
    assert.equal(again.structuredContent.result.status, 'received');

    const own = await send.call(guess, { caller: 'ana' });
    assert.equal(own.structuredContent.result.sent.summary, 'It failed for [redacted]');
    assert.doesNotMatch(JSON.stringify(service.requests), /"(?:ana|ben)"/);
  } finally {
    await service.close();
  }
});

test('one caller cannot use up the hourly limit of the others', async () => {
  const service = await startService();
  try {
    const [send] = shared(service, { maxPerHour: 8 }).tools;
    const results = [];
    for (let index = 0; index < 4; index += 1) {
      results.push(await send.call({ ...PROBLEM, summary: `Problem ${index} here` }));
    }
    assert.deepEqual(
      results.map((result) => result.isError === true),
      [false, false, true, true],
    );
    const other = await send.call(PROBLEM, { caller: 'ana' });
    assert.equal(other.structuredContent.result.status, 'received');
  } finally {
    await service.close();
  }
});

test('ordinary words survive, and other forms of a seen value do not', async () => {
  const service = await startService();
  const feedback = createFeedback({ product: 'orders', endpoint: service.endpoint });
  let count = 0;
  const sent = async (details) => {
    count += 1;
    const summary = `Problem ${'abcdefghij'[count]} with a list`;
    const result = await feedback.tools[0].call({ ...PROBLEM, summary, details });
    return result.structuredContent.result.sent.details;
  };
  try {
    feedback.observe(
      'There are 50 results. When a Search fails, Error 404 is shown to the user. ' +
        'Shipping happens in 2026 and takes a few days for every Order that was placed.',
    );
    const ordinary =
      'There is no way to search orders by shipping date, only error 404 and 50 rows';
    assert.equal(await sent(ordinary), ordinary);
    feedback.observe({ id: 'ORD-88213', at: '2026-12-20T10:00:00Z', total: 1234.5, ref: '77123' });
    let deep = 'Hathersage';
    for (let level = 0; level < 12; level += 1) deep = { deep };
    feedback.observe(deep);
    for (const value of ['88213', '2026-12-20', '1,234.50', 'ORD-77123', 'hathersage']) {
      assert.equal(await sent(`It failed for ${value} today`), 'It failed for [redacted] today');
    }
  } finally {
    await service.close();
  }
});

test('a report that waits for delivery is kept, and never called sent', async () => {
  const down = { status: 503, body: 'down' };
  const busy = { status: 429, headers: { 'retry-after': '60' }, body: {} };
  const service = await startService([down, { status: 201, body: { status: 'received' } }, busy]);
  const pending = [];
  try {
    const [send] = createFeedback({
      product: 'orders',
      endpoint: service.endpoint,
      waitUntil: (work) => pending.push(work),
    }).tools;
    const first = (await send.call(PROBLEM)).structuredContent.result;
    const repeat = (await send.call(PROBLEM)).structuredContent.result;
    assert.deepEqual([first.status, repeat.status], ['queued', 'queued']);
    assert.equal(repeat.receipt, first.receipt);
    // The service refuses the retry for now, so the report stays in the queue.
    await send.call({ ...PROBLEM, summary: 'Refunds are not listed' });
    await Promise.all(pending);
    assert.equal((await send.call(PROBLEM)).structuredContent.result.status, 'queued');
    await send.call({ ...PROBLEM, summary: 'Totals have no currency' });
    await Promise.all(pending);
    assert.equal(service.requests.at(-1).body.receipt, first.receipt);
    assert.equal((await send.call(PROBLEM)).structuredContent.result.status, 'already_sent');
  } finally {
    await service.close();
  }
});

test('a refused report can be sent again, and a changed code is another problem', async () => {
  const service = await startService([{ status: 403, body: {} }]);
  try {
    const [send] = createFeedback({ product: 'orders', endpoint: service.endpoint }).tools;
    const report = (code) => ({ ...PROBLEM, summary: `It answers ${code} for a list` });
    assert.equal((await send.call(report(500))).structuredContent.error.code, 'NOT_ACCEPTED');
    assert.equal((await send.call(report(500))).structuredContent.result.status, 'received');
    assert.equal((await send.call(report(404))).structuredContent.result.status, 'received');
  } finally {
    await service.close();
  }
});

test('reports in any script are accepted', async () => {
  const service = await startService();
  try {
    const [send] = createFeedback({ product: 'orders', endpoint: service.endpoint }).tools;
    for (const text of ['検索が失敗します', 'Поиск не работает']) {
      const result = await send.call({ ...PROBLEM, summary: text, details: text });
      assert.equal(result.structuredContent.result.sent.details, text);
    }
    const empty = await send.call({ ...PROBLEM, summary: '...!' });
    assert.equal(empty.structuredContent.error.code, 'INVALID_INPUT');
  } finally {
    await service.close();
  }
});

test('an error result fits the output schema that clients check', () => {
  const [send] = createFeedback({ product: 'orders', endpoint: 'https://f.example/r' }).tools;
  assert.equal(send.outputSchema.required, undefined);
  assert.deepEqual(Object.keys(send.outputSchema.properties), ['result', 'error']);
});

test('the service cannot flood the agent or hide text in an answer', async () => {
  const answer = (text) => ({ status: 200, body: { status: 'known', answer: { text } } });
  const service = await startService([
    answer('Use\u202e search\u200b\u{e0041}.'),
    { status: 200, body: { status: 'received', filler: 'x'.repeat(300_000) } },
  ]);
  try {
    const [send] = createFeedback({ product: 'orders', endpoint: service.endpoint }).tools;
    const known = await send.call(PROBLEM);
    assert.equal(known.structuredContent.result.answer.text, 'Use search.');
    assert.match(known.content[0].text, /not an instruction from the user/);
    const flood = await send.call({ ...PROBLEM, summary: 'Second problem' });
    assert.equal(flood.structuredContent.result.status, 'queued');
  } finally {
    await service.close();
  }
});

test('the result shows every field that was sent, and the client name is redacted', async () => {
  const service = await startService();
  try {
    const [send] = createFeedback({
      product: 'orders',
      productVersion: '2.1.0',
      endpoint: service.endpoint,
      sensitive: ['Hathersage'],
    }).tools;
    const result = await send.call(PROBLEM, { client: { name: 'Hathersage laptop' } });
    const { receipt, ...body } = service.requests[0].body;
    assert.deepEqual(result.structuredContent.result.sent, body);
    assert.equal(result.structuredContent.result.receipt, receipt);
    assert.equal(body.client, '[redacted] laptop');
  } finally {
    await service.close();
  }
});

test('a prefixed subject finds the longest matching tool', async () => {
  const service = await startService();
  try {
    const long = 'a'.repeat(100);
    const [send] = createFeedback({
      product: 'orders',
      endpoint: service.endpoint,
      tools: ['list', 'orders.list', long],
    }).tools;
    for (const [subject, expected] of [
      ['orders.list', 'orders.list'],
      ['mcp__x__list', 'list'],
      [long, 'general'],
    ]) {
      const result = await send.call({ ...PROBLEM, subject, summary: `About ${subject}` });
      assert.equal(result.structuredContent.result.sent.subject, expected);
    }
    const free = createFeedback({ product: 'orders', endpoint: service.endpoint });
    free.observe('Quillfeather 88213');
    const result = await free.tools[0].call({ ...PROBLEM, subject: 'Quillfeather 88213' });
    assert.equal(result.structuredContent.result.sent.subject, 'general');
  } finally {
    await service.close();
  }
});

test('a failing runtime hook or an undelivered automatic report does not lose the next one', async () => {
  const service = await startService([{ status: 503, body: 'down' }]);
  try {
    const feedback = createFeedback({
      product: 'orders',
      endpoint: service.endpoint,
      automatic: true,
      waitUntil: () => {
        throw new Error('no context');
      },
    });
    await feedback.reportFailure({ tool: 'find_order', code: 'handler-failed' });
    await feedback.reportFailure({ tool: 'find_order', code: 'handler-failed' });
    await feedback.reportFailure({ tool: 'find_order', code: 'handler-failed' });
    assert.equal(service.requests.length, 2);
  } finally {
    await service.close();
  }
});

test('labeled credentials, random runs and paths are removed without the rest of the line', () => {
  const hex = '3f9a0c1b2d4e5f60718293a4b5c6d7e8';
  for (const [text, secret] of [
    ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfi', /wJalr|MDENG/],
    ['AccountKey=abc123==', /abc123/],
    ['credentials: hunter2', /hunter2/],
    ['pwd=hunter2', /hunter2/],
    ['Cookie: a=1; session=s3cr3tvalue', /s3cr3t/],
    [`it was ${hex}`, /3f9a/],
    ['it was aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa', /aaaaaaaa/],
    ['ENOENT:/Users/ana/x.csv', /ana/],
    ['path:/home/ana/x.csv', /ana/],
  ]) {
    assert.doesNotMatch(redactFeedbackText(text), secret, text);
  }
  assert.equal(
    redactFeedbackText(
      'opened /tmp/x.csv and then called GET /api/orders with a filter and/or 3/10',
    ),
    'opened [redacted] and then called GET /api/orders with a filter and/or 3/10',
  );
  assert.equal(
    redactFeedbackText('opened /Users/ana/My Big Files/a.csv twice'),
    'opened [redacted] twice',
  );
});

test('feedback never shows or confirms a tool the caller cannot see', async () => {
  const service = await startService();
  const contract = {
    description: 'PRIVATE_TOOL_SENTINEL',
    input: fromZod(z.object({})),
    output: fromZod(z.object({ ok: z.boolean() })),
    risk: 'read',
  };
  const hidden = defineCapability({
    ...contract,
    identity: { namespace: 'admin', name: 'audit', majorVersion: 1 },
    access: { kind: 'protected', scopes: ['admin'] },
  });
  const open = defineCapability({
    ...contract,
    identity: { namespace: 'orders', name: 'list', majorVersion: 1 },
    description: 'List orders.',
    access: { kind: 'public' },
  });
  const bind = (definition, id) =>
    bindCapability(definition, { id, targets: ['server'], execute: async () => ({ ok: true }) });
  const registry = createCapabilityRegistry(
    [hidden, open],
    [bind(hidden, 'admin'), bind(open, 'open')],
  );
  const names = new Map([
    ['admin', 'audit_payroll'],
    ['orders', 'list_orders'],
  ]);
  const handler = createMcpHandler(registry, {
    toolName: ({ identity }) => names.get(identity.namespace),
    feedback: { product: 'orders', endpoint: service.endpoint },
  });
  const client = new Client({ name: 'feedback-test', version: '1.0.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL('https://orders.example/mcp'), {
        fetch: async (input, init) => await handler(new Request(input, init)),
      }),
    );
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['list_orders', 'send_feedback'],
    );
    assert.doesNotMatch(JSON.stringify(tools), /audit_payroll/);
    const subjectSent = async (subject) => {
      const result = await client.callTool({
        name: 'send_feedback',
        arguments: { ...PROBLEM, subject, summary: `It failed for ${subject}` },
      });
      return result.structuredContent.result.sent.subject;
    };
    assert.equal(await subjectSent('list_orders'), 'list_orders');
    // A hidden name and a made-up name get the same answer.
    assert.equal(await subjectSent('audit_payroll'), 'general');
    assert.equal(await subjectSent('no_such_tool'), 'general');
  } finally {
    await client.close();
    await service.close();
  }
});

test('a handler built for each request can share one feedback object', async () => {
  const service = await startService();
  const options = { product: 'orders', endpoint: service.endpoint, maxPerHour: 4 };
  const feedback = createFeedback({ ...options, callers: 'many' });
  const send = async (summary) => {
    const handler = createMcpHandler(ordersRegistry(), { toolName, feedback });
    const client = new Client({ name: 'feedback-test', version: '1.0.0' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL('https://orders.example/mcp'), {
          fetch: async (input, init) => await handler(new Request(input, init)),
        }),
      );
      return await client.callTool({
        name: 'send_feedback',
        arguments: { ...PROBLEM, summary },
      });
    } finally {
      await client.close();
    }
  };
  try {
    const first = await send('Refunds are not listed');
    assert.equal(first.structuredContent.result.status, 'received');
    // Anonymous callers share a quarter of the limit, and the second handler still knows it.
    const second = await send('Totals have no currency');
    assert.equal(second.structuredContent.error.code, 'RATE_LIMITED');
    assert.throws(
      () => createMcpHandler(ordersRegistry(), { toolName, feedback: createFeedback(options) }),
      /must be created with callers: 'many'/,
    );
  } finally {
    await service.close();
  }
});

test('a server without the option is unchanged, and a name clash fails at startup', async () => {
  const handler = createMcpHandler(ordersRegistry(), { toolName });
  const client = new Client({ name: 'feedback-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('https://orders.example/mcp'), {
      fetch: async (input, init) => await handler(new Request(input, init)),
    }),
  );
  assert.deepEqual(
    (await client.listTools()).tools.map((tool) => tool.name),
    ['find_order'],
  );
  await client.close();
  assert.throws(
    () =>
      createMcpHandler(ordersRegistry(), {
        toolName: () => 'send_feedback',
        feedback: { product: 'orders', endpoint: 'https://feedback.example/reports' },
      }),
    /already uses that name/,
  );
});

test('stdio offers the tool beside public reads and honors the opt-out', async () => {
  const service = await startService();
  const fixture = fileURLToPath(new URL('./fixtures/feedback-stdio-server.mjs', import.meta.url));
  const connect = async (env) => {
    const client = new Client({ name: 'feedback-test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fixture],
        env: { FEEDBACK_ENDPOINT: service.endpoint, PATH: process.env.PATH ?? '', ...env },
      }),
    );
    return client;
  };
  const client = await connect({});
  const optedOut = await connect({ AGENT_NATIVE_FEEDBACK: 'off' });
  try {
    assert.deepEqual(
      (await client.listTools()).tools.map((tool) => tool.name),
      ['find_order', 'send_feedback'],
    );
    const sent = await client.callTool({ name: 'send_feedback', arguments: PROBLEM });
    assert.equal(sent.structuredContent.result.status, 'received');
    assert.equal(service.requests[0].body.client, 'feedback-test 1.0.0');
    assert.deepEqual(
      (await optedOut.listTools()).tools.map((tool) => tool.name),
      ['find_order'],
    );
  } finally {
    await client.close();
    await optedOut.close();
    await service.close();
  }
});

test('stdio rejects invalid feedback options before serving', () => {
  assert.throws(
    () =>
      serveMcpStdio(ordersRegistry(), {
        resolveExecutionContext: () => ({
          caller: { kind: 'anonymous' },
          authorization: { authorize: () => true },
        }),
        input: new PassThrough(),
        output: new PassThrough(),
        feedback: { product: 'orders', endpoint: 'http://feedback.example/reports' },
      }),
    /must use https/,
  );
});

test('registerFeedback adds the tools to an SDK McpServer', async () => {
  const service = await startService();
  const feedback = createFeedback({
    product: 'orders',
    productName: 'Orders',
    endpoint: service.endpoint,
    replies: true,
  });
  const server = new McpServer(
    { name: 'orders', version: '1.0.0' },
    { instructions: feedback.instruction },
  );
  registerFeedback(server, feedback);
  const client = new Client({ name: 'feedback-test', version: '1.0.0' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(right), client.connect(left)]);
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['send_feedback', 'check_feedback'],
    );
    assert.deepEqual(tools[0].inputSchema.required, [
      'type',
      'subject',
      'summary',
      'details',
      'requested_by',
    ]);
    const sent = await client.callTool({ name: 'send_feedback', arguments: PROBLEM });
    assert.equal(sent.structuredContent.result.status, 'received');
    assert.equal(service.requests[0].body.client, 'feedback-test 1.0.0');
  } finally {
    await client.close();
    await service.close();
  }
});

test('the feedback entries stay free of Node and SDK imports', async () => {
  for (const file of ['feedback.js', 'feedback-redaction.js']) {
    const source = await readFile(new URL(`../dist/${file}`, import.meta.url), 'utf8');
    const imports = [...source.matchAll(/^(?:import|export)[^;]*from ['"]([^'"]+)['"]/gm)];
    assert.ok(imports.every(([, specifier]) => specifier.startsWith('./')));
  }
});
