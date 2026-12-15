import DOMPurify from 'isomorphic-dompurify';

/**
 * Output sanitising for the DB -> DTO boundary (Stored XSS defence).
 *
 * Everything the API returns is plain text: all HTML tags and attributes are
 * removed (script/style content is dropped entirely). The web client renders
 * these strings as escaped JSX text and never as HTML.
 *
 * DOMPurify serialises text with `&lt; &gt; &amp;` entities; we turn those back
 * into characters so ordinary text such as "3 < 5" is not shown garbled, but we
 * keep `&lt;` encoded whenever it precedes something that looks like a tag.
 */
export function sanitizeText(input: string): string {
  // Fast path: without '<' no tag can exist, and entities are already inert.
  if (input.indexOf('<') === -1) return input;
  const cleaned = DOMPurify.sanitize(input, {
    ALLOWED_TAGS: [],
    ALLOWED_ATTR: [],
    KEEP_CONTENT: true,
  });
  return cleaned
    .replace(/&lt;(?![a-zA-Z/!?])/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

const MAX_DEPTH = 20;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Recursively sanitises every string in arrays / plain objects. Dates, Decimals, etc. are left alone. */
export function sanitizeDeep<T>(value: T, depth = 0): T {
  if (typeof value === 'string') return sanitizeText(value) as unknown as T;
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    return value.map((v) => sanitizeDeep(v, depth + 1)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeDeep(v, depth + 1);
    return out as T;
  }
  return value;
}
