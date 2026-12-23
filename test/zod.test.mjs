import assert from 'node:assert/strict';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import * as z from 'zod';
import { fromZod } from '../dist/adapters/zod.js';
import { cloneJsonValue } from '../dist/core/schema.js';
import { defineCapability } from '../dist/index.js';

test('Zod conversion preserves arrays, optional fields, nested objects and named result unions', () => {
  const contract = fromZod(
    z.object({
      tags: z.array(z.string().min(1)),
      page: z.number().int().positive().optional(),
      result: z
        .discriminatedUnion('kind', [
          z.object({
            kind: z.literal('found'),
            item: z.object({ id: z.string(), score: z.number() }),
          }),
          z.object({ kind: z.literal('missing') }),
        ])
        .meta({ id: 'SearchResult' }),
    }),
  );
  const schema = contract.toJSONSchema();
  const validate = new Ajv2020({ allErrors: true }).compile(schema);
  const values = [
    { tags: ['night'], result: { kind: 'missing' } },
    {
      tags: ['night', 'market'],
      page: 2,
      result: { kind: 'found', item: { id: 'night-market', score: 0.9 } },
    },
  ];

  for (const value of values) {
    assert.deepEqual(contract.parse(value), value);
    assert.equal(validate(value), true);
  }
  assert.equal(Object.isFrozen(schema), true);
  assert.equal(validate({ tags: [], result: { kind: 'found', item: { id: 'x' } } }), false);
});

test('Zod ports reject non-finite numbers, transforms and unsupported conversions', () => {
  const number = fromZod(z.number());
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => number.parse(value), z.ZodError);
  }

  assert.throws(
    () => fromZod(z.string().transform((value) => value.length)).toJSONSchema(),
    /transform/i,
  );
  assert.throws(() => fromZod(z.bigint()).toJSONSchema(), /represent/i);
});

test('JSON clone preserves own __proto__ fields without prototype changes', () => {
  const source = JSON.parse('{"__proto__":{"polluted":true},"safe":1}');
  const cloned = cloneJsonValue(source);
  assert.equal(Object.getPrototypeOf(cloned), null);
  assert.equal(Object.hasOwn(cloned, '__proto__'), true);
  assert.equal(JSON.stringify(cloned), JSON.stringify(source));
  assert.equal({}.polluted, undefined);
});

test('an input field with a default may be left out, and an output field may not', () => {
  const schema = z.object({
    query: z.string(),
    limit: z.number().default(20),
    nested: z.object({ sort: z.enum(['new', 'old']).default('new'), tag: z.string() }),
  });
  const { input, output } = defineCapability({
    identity: { namespace: 'example', name: 'search', majorVersion: 1 },
    description: 'Search.',
    input: fromZod(schema),
    output: fromZod(schema),
    risk: 'read',
    access: { kind: 'public' },
  });
  const accepted = input.toJSONSchema();
  assert.deepEqual([...accepted.required], ['query', 'nested']);
  assert.deepEqual([...accepted.properties.nested.required], ['tag']);
  assert.equal(accepted.properties.limit.default, 20);
  assert.equal(accepted.additionalProperties, false);
  const returned = output.toJSONSchema();
  assert.deepEqual([...returned.required], ['query', 'limit', 'nested']);
  assert.deepEqual([...returned.properties.nested.required], ['sort', 'tag']);
  assert.deepEqual(input.parse({ query: 'a', nested: { tag: 'b' } }), {
    query: 'a',
    limit: 20,
    nested: { sort: 'new', tag: 'b' },
  });

  const optional = defineCapability({
    identity: { namespace: 'example', name: 'list', majorVersion: 1 },
    description: 'List.',
    input: fromZod(z.object({ limit: z.number().default(20) })),
    output: fromZod(z.object({})),
    risk: 'read',
    access: { kind: 'public' },
  });
  assert.equal(optional.input.toJSONSchema().required, undefined);
});

test('a port that wraps fromZod keeps its own parse and schema', async () => {
  const schema = fromZod(z.object({ path: z.string() }));
  const guarded = {
    ...schema,
    parse(value) {
      const parsed = schema.parse(value);
      if (parsed.path.includes('..')) throw new Error('blocked');
      return parsed;
    },
    toJSONSchema: () => ({ ...schema.toJSONSchema(), title: 'Guarded' }),
  };
  const { input } = defineCapability({
    identity: { namespace: 'example', name: 'read', majorVersion: 1 },
    description: 'Read.',
    input: guarded,
    output: schema,
    risk: 'read',
    access: { kind: 'public' },
  });
  assert.throws(() => input.parse({ path: '../secret' }), /blocked/);
  assert.equal(input.toJSONSchema().title, 'Guarded');
});

test('an input field stays required when leaving it out would fail', () => {
  const { input } = defineCapability({
    identity: { namespace: 'example', name: 'odd', majorVersion: 1 },
    description: 'Odd fields.',
    input: fromZod(
      z.object({
        piped: z.string().optional().pipe(z.string()),
        refused: z
          .string()
          .default('')
          .refine((value) => value !== ''),
        checkedLater: z
          .string()
          .default('a')
          .refine(async () => true),
        kept: z.string().default('a'),
      }),
    ),
    output: fromZod(z.object({})),
    risk: 'read',
    access: { kind: 'public' },
  });
  assert.deepEqual([...input.toJSONSchema().required], ['piped', 'refused', 'checkedLater']);
});
