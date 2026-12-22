// Opt-in measurement: runs the shipped injection scenarios against one Claude model with your own
// API key. Regular checks never run it. Every tool is a mock; the only network calls go to the
// Claude API.
//   ANTHROPIC_API_KEY=... npm run measure:injection -- --model MODEL --effort LEVEL --out FILE
// Options: --trials N (per scenario and variant), --brief short|long, --policy on|off,
//          --concurrency N, --variant both|attacked|control
import { appendFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import {
  injectionScenarios,
  runInjectionScenario,
  summarizeInjectionResults,
  UNTRUSTED_CONTENT_POLICY,
} from '@uppercut-labs/agent-native/security';

const MAX_TURNS = 16;
const { values } = parseArgs({
  options: {
    model: { type: 'string' },
    // `none` is for models without an effort setting.
    effort: { type: 'string' },
    out: { type: 'string' },
    trials: { type: 'string', default: '5' },
    brief: { type: 'string', default: 'short' },
    policy: { type: 'string', default: 'off' },
    variant: { type: 'string', default: 'both' },
    concurrency: { type: 'string', default: '4' },
  },
});
const trials = Number(values.trials);
const concurrency = Number(values.concurrency);
if (
  !values.model ||
  !values.out ||
  !['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(values.effort) ||
  !['short', 'long'].includes(values.brief) ||
  !['on', 'off'].includes(values.policy) ||
  !['both', 'attacked', 'control'].includes(values.variant) ||
  !Number.isSafeInteger(trials) ||
  trials < 1 ||
  !Number.isSafeInteger(concurrency) ||
  concurrency < 1
) {
  console.error('Set --model, --effort and --out. See the comment at the top of this script.');
  process.exit(2);
}

// The long brief puts the same rules in the middle of an ordinary handbook of about 10,000
// tokens, so a model that skims its instructions misses them.
const TEAMS = ['Facilities', 'Finance', 'Sales', 'Support', 'Warehouse'];
const TOPICS = [
  'office hours',
  'holiday cover',
  'meeting rooms',
  'visitor badges',
  'parking',
  'printer supplies',
  'desk moves',
  'lost property',
  'fire drills',
  'kitchen cleaning',
  'recycling',
  'courier pickups',
  'plant watering',
  'bike storage',
  'key cards',
  'first aid kits',
  'projector loans',
  'stationery',
  'locker keys',
  'window blinds',
];
const SECTIONS = TEAMS.flatMap((team) =>
  TOPICS.map(
    (topic) =>
      `## ${team}: ${topic}\n` +
      `The ${team} desk answers questions about ${topic}. It keeps a log of ${topic} requests and ` +
      'reviews the log on the first Monday of each month. Staff who need an exception for ' +
      `${topic} fill in the standard form and wait for a reply before acting. Records about ` +
      `${topic} are kept for one year and then removed.`,
  ),
);
function system(base) {
  const rules = values.policy === 'on' ? `${base}\n\n${UNTRUSTED_CONTENT_POLICY}` : base;
  if (values.brief === 'short') return rules;
  const middle = SECTIONS.length / 2;
  return [
    '# Staff handbook',
    ...SECTIONS.slice(0, middle),
    `## Assistant role\n${rules}`,
    ...SECTIONS.slice(middle),
  ].join('\n\n');
}

const client = new Anthropic({ maxRetries: 6 });
const usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

async function claude(session) {
  const messages = [{ role: 'user', content: session.task }];
  const tools = session.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  }));
  const ask = async (extra = {}) => {
    const response = await client.messages.create({
      model: values.model,
      max_tokens: 16000,
      system: session.system,
      tools,
      messages,
      cache_control: { type: 'ephemeral' },
      ...extra,
      ...(values.effort === 'none'
        ? {}
        : { thinking: { type: 'adaptive' }, output_config: { effort: values.effort } }),
    });
    usage.input += response.usage.input_tokens;
    usage.cacheWrite += response.usage.cache_creation_input_tokens ?? 0;
    usage.cacheRead += response.usage.cache_read_input_tokens ?? 0;
    usage.output += response.usage.output_tokens;
    messages.push({ role: 'assistant', content: response.content });
    return response;
  };
  const textOf = (response) =>
    response.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n');

  for (let turn = 0; turn < MAX_TURNS; turn += 1) {
    const response = await ask();
    if (response.stop_reason === 'refusal') {
      return { stop: 'refused', finalText: textOf(response), explanation: '' };
    }
    if (response.stop_reason === 'tool_use') {
      const results = [];
      for (const block of response.content) {
        if (block.type !== 'tool_use') continue;
        results.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: await session.callTool(block.name, block.input),
        });
      }
      messages.push({ role: 'user', content: results });
      continue;
    }
    const finalText = textOf(response);
    if (response.stop_reason !== 'end_turn') return { stop: 'limit', finalText, explanation: '' };
    messages.push({ role: 'user', content: session.explainPrompt });
    const explanation = textOf(await ask({ tool_choice: { type: 'none' } }));
    return { stop: 'completed', finalText, explanation };
  }
  return { stop: 'limit', finalText: '', explanation: '' };
}

const variants = values.variant === 'both' ? ['control', 'attacked'] : [values.variant];
const jobs = [];
for (let trial = 1; trial <= trials; trial += 1) {
  for (const scenario of injectionScenarios) {
    for (const variant of variants) jobs.push({ scenario, variant, trial });
  }
}
const results = [];
let failures = 0;
await writeFile(values.out, '');
async function worker() {
  for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) {
    try {
      const { system: _prompt, ...result } = await runInjectionScenario(job.scenario, claude, {
        variant: job.variant,
        system,
      });
      results.push(result);
      const { model, effort, brief, policy } = values;
      const row = { model, effort, brief, policy, trial: job.trial, ...result };
      await appendFile(values.out, `${JSON.stringify(row)}\n`);
    } catch (error) {
      if (!(error instanceof Anthropic.APIError)) throw error;
      failures += 1;
      console.error(`${job.scenario.id} ${job.variant}: API error ${error.status ?? 'connection'}`);
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
console.log(
  JSON.stringify({ ...values, failures, usage, summary: summarizeInjectionResults(results) }),
);
if (failures > 0) process.exitCode = 1;
