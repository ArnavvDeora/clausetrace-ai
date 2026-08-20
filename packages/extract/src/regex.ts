import { ENTITY_TYPES, type EntityType, type ExtractedEntity } from './types.js';

/** Ordered: earlier patterns win a contested span, so an endpoint beats a bare path. */
const PATTERNS: ReadonlyArray<{ type: EntityType; re: RegExp }> = [
  // Frames first: a frame contains a file path, and the frame is the better unit.
  // Java and Node: `com.foo.Bar.baz(Bar.java:214)`, `Object.connect (/app/pool.js:42:15)`
  { type: 'STACK_TRACE', re: /\b[\w.$]+\s*\((?:[\w./\\-]+):\d+(?::\d+)?\)/g },
  // Python: `File "/srv/app/pool.py", line 88, in acquire`
  { type: 'STACK_TRACE', re: /File\s+"[^"]+",\s*line\s+\d+(?:,\s*in\s+[\w.]+)?/g },
  { type: 'API_ENDPOINT', re: /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9._~\-/{}]*)/gi },
  { type: 'ERROR_CODE', re: /\b(?:ERR|ERROR|SQLSTATE|E)[-_][A-Z0-9]{2,}\b/gi },
  { type: 'ERROR_CODE', re: /\bHTTP[\s-]?(\d{3})\b/gi },
  { type: 'FILE_PATH', re: /\b[\w.-]+(?:\/[\w.-]+)+\.[A-Za-z]{1,5}\b/g },
  { type: 'SERVICE_NAME', re: /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g },
];

export function canonicalise(type: EntityType, raw: string): string {
  switch (type) {
    case 'ERROR_CODE': {
      const http = /^HTTP[\s-]?(\d{3})$/i.exec(raw.trim());
      return http ? `HTTP-${http[1]}` : raw.trim().toUpperCase();
    }
    case 'SERVICE_NAME':
      return raw.trim().toLowerCase();
    case 'STACK_TRACE':
      // Collapsed whitespace only: the frame is evidence, and rewriting it further
      // would stop it matching the text it came from.
      return raw.trim().replace(/\s+/g, ' ');
    case 'API_ENDPOINT': {
      const [verb = '', ...rest] = raw.trim().split(/\s+/);
      return `${verb.toUpperCase()} ${rest.join(' ')}`;
    }
    case 'FILE_PATH':
      return raw.trim();
  }
}

export function extractEntities(text: string): ExtractedEntity[] {
  const found: ExtractedEntity[] = [];
  const claimed: Array<[number, number]> = [];
  const seen = new Set<string>();

  for (const { type, re } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;

      // A span already claimed by an earlier, more specific pattern is skipped —
      // "POST /api/checkout" must not also register as a file path.
      if (claimed.some(([s, e]) => start < e && end > s)) continue;

      const canonicalValue = canonicalise(type, m[0]);
      const key = `${type}:${canonicalValue}`;
      claimed.push([start, end]);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ type, canonicalValue, rawValue: m[0], start, end });
    }
  }

  return found.sort((a, b) => a.start - b.start);
}

export { ENTITY_TYPES };
export type { EntityType, ExtractedEntity };
