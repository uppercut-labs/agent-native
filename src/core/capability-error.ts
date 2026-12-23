import { cloneJsonValue, type JsonValue } from './schema.js';

const CODE_PATTERN: RegExp = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

export type CapabilityErrorDetails = Readonly<Record<string, JsonValue>>;

export type CapabilityErrorOptions = {
  readonly code: string;
  readonly message: string;
  /** Extra JSON fields for the caller, such as a status or a request ID. Undefined ones are dropped. */
  readonly details?: Readonly<Record<string, JsonValue | undefined>>;
};

/**
 * An error a binding throws for its caller to read. The executor passes its code, message and
 * details on; every other exception becomes `handler-failed` with nothing from the exception.
 */
export class CapabilityError extends Error {
  public readonly code: string;
  public readonly details: CapabilityErrorDetails;

  public constructor(options: CapabilityErrorOptions) {
    if (typeof options.code !== 'string' || !CODE_PATTERN.test(options.code)) {
      throw new TypeError(
        'code must be 1 to 64 letters, digits, _, . or -, starting with a letter',
      );
    }
    if (typeof options.message !== 'string' || options.message.trim() === '') {
      throw new TypeError('message must be a non-empty string');
    }
    const details: Readonly<Record<string, JsonValue | undefined>> = options.details ?? {};
    if (typeof details !== 'object' || details === null || Array.isArray(details)) {
      throw new TypeError('details must be an object');
    }
    if ('code' in details || 'message' in details) {
      throw new TypeError('details cannot replace code or message');
    }
    super(options.message);
    this.name = 'CapabilityError';
    this.code = options.code;
    const defined: [string, JsonValue | undefined][] = Object.entries(details).filter(
      ([, value]: [string, JsonValue | undefined]): boolean => value !== undefined,
    );
    this.details = cloneJsonValue(Object.fromEntries(defined), 'details') as CapabilityErrorDetails;
  }
}
