import * as z from 'zod';
import { cloneJsonValue, type JsonValue, type SchemaPort } from '../core/schema.js';

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

// Zod describes what `parse` returns, where a field with a default is always present. A caller
// may leave that field out.
const allowOmittedDefaults: NonNullable<z.core.ToJSONSchemaParams['override']> = ({
  zodSchema,
  jsonSchema,
}): void => {
  if (zodSchema._zod.def.type !== 'object' || jsonSchema.required === undefined) return;
  const { shape }: z.core.$ZodObjectDef = zodSchema._zod.def;
  const required: string[] = jsonSchema.required.filter(
    (key: string): boolean => shape[key]?._zod.optin === undefined,
  );
  if (required.length === 0) delete jsonSchema.required;
  else jsonSchema.required = required;
};

function toPort<Schema extends z.ZodType>(
  schema: Schema,
  params: z.core.ToJSONSchemaParams,
): SchemaPort<z.output<Schema>> {
  return {
    parse(input: unknown): z.output<Schema> {
      return schema.parse(input);
    },
    toJSONSchema(): Readonly<Record<string, unknown>> {
      const converted: JsonValue = cloneJsonValue(
        z.toJSONSchema(schema, { unrepresentable: 'throw', ...params }),
        'JSON Schema',
      );
      if (isReadonlyArray(converted) || converted === null || typeof converted !== 'object') {
        throw new TypeError('Zod schema must convert to a JSON Schema object');
      }
      return converted;
    },
  };
}

export function fromZod<Schema extends z.ZodType>(schema: Schema): SchemaPort<z.output<Schema>> {
  return Object.freeze({
    ...toPort(schema, {}),
    forInput: (): SchemaPort<z.output<Schema>> =>
      Object.freeze(toPort(schema, { override: allowOmittedDefaults })),
  });
}
