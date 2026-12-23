// Removes what a feedback report must not carry. The credential rules match values by the label
// next to them; the rest match by shape. Redaction is a safety net behind the tool description,
// which already tells the agent to write in its own words.

const PLACEHOLDER: string = '[redacted]';

const PRIVATE_KEY_BLOCK: RegExp =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
// scheme://user:password@host, and scheme://token@host
const URL_USERINFO: RegExp = /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi;
// Authorization: Bearer <value>, "authorization": "Basic <value>"
const AUTHORIZATION: RegExp =
  /(?<![A-Za-z0-9_.-])((?:proxy-)?authorization)(["']?\s*[:=]\s*["']?)((?:bearer|basic|digest|token)\s+)?([^\s,;&"'})]+)/gi;
const BEARER: RegExp = /\b(bearer\s+)[^\s,;"']+/gi;
// access_token=<value>, "client_secret": "<value>", ?api-key=<value>, password: <value>
const KEY_VALUE: RegExp =
  /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|passphrase|api[_-]?key|credential|private[_-]?key|cookie))(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&"'})]+)/gi;
const TOKEN_PREFIX: RegExp =
  /\b(?:sk-|sk_live_|sk_test_|pk_live_|rk_live_|whsec_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|xapp-|npm_|pypi-|hf_|AIza|AKIA|ASIA)[A-Za-z0-9_-]{8,}/g;
const JWT: RegExp = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const EMAIL: RegExp =
  /[A-Za-z0-9.!#$%&'*+=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// A query or fragment can name an account, a project or a token, so only the address stays.
const URL_QUERY_OR_HASH: RegExp = /(\bhttps?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi;
// Absolute paths name people and projects. Folder names may hold spaces, so a segment that is
// followed by another separator is taken whole. Routes such as /api/orders are kept.
const WINDOWS_PATH: RegExp =
  /(?:\b[A-Za-z]:[\\/]|(?<![\w\\])\\\\)(?:[^\n\\/"'<>|]*[\\/])*[^\s\\/"'<>|]*/g;
const UNIX_PATH: RegExp =
  /(?:\bfile:\/\/|(?<![\w~-])~\/|(?<![\w.:/~-])\/(?:Users|home|root|tmp|var|private|mnt|media|Volumes|etc|opt|srv|usr|workspace|workspaces)\/)(?:[^\n/"'<>|]*\/)*[^\s/"'<>|]*/g;
const LONG_RUN: RegExp = /[A-Za-z0-9_+=-]{32,}/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function entropy(value: string): number {
  let counts: Map<string, number> = new Map();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let bits: number = 0;
  for (const count of counts.values()) {
    const probability: number = count / value.length;
    bits -= probability * Math.log2(probability);
  }
  return bits;
}

// Long tool names have few digits; keys, hashes and ids have many.
function looksRandom(value: string): boolean {
  return (value.match(/\d/g)?.length ?? 0) >= 2 && /[A-Za-z]/.test(value) && entropy(value) >= 3.5;
}

/**
 * Replaces credentials, email addresses, URL queries, absolute file paths, long random strings
 * and the given private values with `[redacted]`. Running it twice changes nothing more. It is
 * best effort: it recognizes shapes and labels, not meaning.
 */
export function redactFeedbackText(text: string, sensitive: readonly string[] = []): string {
  let result: string = text
    .replace(PRIVATE_KEY_BLOCK, PLACEHOLDER)
    .replace(URL_USERINFO, `$1${PLACEHOLDER}@`)
    .replace(
      AUTHORIZATION,
      (_match: string, name: string, separator: string, scheme: string | undefined): string =>
        `${name}${separator}${scheme ?? ''}${PLACEHOLDER}`,
    )
    .replace(BEARER, `$1${PLACEHOLDER}`)
    .replace(
      KEY_VALUE,
      (_match: string, name: string, separator: string, value: string): string => {
        const quote: string = value.length > 1 && /^["']/.test(value) ? value.charAt(0) : '';
        return `${name}${separator}${quote}${PLACEHOLDER}${quote}`;
      },
    )
    .replace(TOKEN_PREFIX, PLACEHOLDER)
    .replace(JWT, PLACEHOLDER);
  // Longest first, so a home folder goes before the user name inside it. Values under three
  // characters would redact ordinary words.
  const known: readonly string[] = [
    ...new Set(sensitive.map((value: string): string => value.trim())),
  ]
    .filter((value: string): boolean => value.length >= 3)
    .sort((left: string, right: string): number => right.length - left.length);
  for (const value of known) {
    result = result.replace(
      new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(value)}(?![A-Za-z0-9_])`, 'gi'),
      PLACEHOLDER,
    );
  }
  return result
    .replace(EMAIL, PLACEHOLDER)
    .replace(URL_QUERY_OR_HASH, `$1?${PLACEHOLDER}`)
    .replace(WINDOWS_PATH, PLACEHOLDER)
    .replace(UNIX_PATH, PLACEHOLDER)
    .replace(LONG_RUN, (run: string): string => (looksRandom(run) ? PLACEHOLDER : run));
}

const WORD: RegExp = /[\p{L}\p{N}][\p{L}\p{N}_-]*/gu;
const MAX_SEEN: number = 5000;
const SEEN_FOR_MS: number = 3_600_000;
const MAX_DEPTH: number = 6;

/**
 * Remembers names and numbers that passed through the server's tools, so that a report cannot
 * repeat them. An agent told to leave them out still copies some. Words stay in memory for an hour
 * and are only ever used to remove text.
 */
export class SeenValues {
  #words: Map<string, number> = new Map();

  /** Reads the text values of a tool's input or result. Property names are not private. */
  observe(value: unknown, depth: number = 0): void {
    if (typeof value === 'string') {
      for (const [word] of value.slice(0, 20_000).matchAll(WORD)) {
        if (!isIdentifying(word)) continue;
        const key: string = word.toLowerCase();
        // Setting it again moves it to the end, so the oldest word is always first.
        this.#words.delete(key);
        this.#words.set(key, Date.now());
      }
      while (this.#words.size > MAX_SEEN) {
        const [oldest] = this.#words.keys();
        if (oldest !== undefined) this.#words.delete(oldest);
      }
    } else if (typeof value === 'number') {
      this.observe(String(value), depth);
    } else if (typeof value === 'object' && value !== null && depth < MAX_DEPTH) {
      for (const item of Object.values(value)) this.observe(item, depth + 1);
    }
  }

  /** Replaces the remembered words, except those in `keep`, such as the names of tools. */
  redact(text: string, keep: readonly string[]): string {
    const oldest: number = Date.now() - SEEN_FOR_MS;
    const kept: Set<string> = new Set(
      keep.flatMap((name): string[] => [
        name.toLowerCase(),
        ...(name.toLowerCase().match(WORD) ?? []),
      ]),
    );
    return text
      .replace(WORD, (word: string): string => {
        const key: string = word.toLowerCase();
        return !kept.has(key) && (this.#words.get(key) ?? 0) > oldest ? PLACEHOLDER : word;
      })
      .replace(/\[redacted\](?:[ ,]+\[redacted\])+/g, PLACEHOLDER);
  }
}

// Capitalized words of four letters or more, and words with at least two digits.
function isIdentifying(word: string): boolean {
  return (/^\p{Lu}/u.test(word) && word.length >= 4) || (word.match(/\p{N}/gu)?.length ?? 0) >= 2;
}
