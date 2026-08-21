import { ENTITY_TYPES, type EntityType, type ExtractedEntity } from './types.js';

/**
 * Only real source and config extensions. Without this, "was slow/stopping. If we…"
 * matched the path "slow/stopping.If" — the pattern ran across a sentence boundary
 * and took the following word as an extension.
 */
const SOURCE_EXTENSIONS = [
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt',
  'scala', 'php', 'cs', 'c', 'h', 'cpp', 'hpp', 'swift', 'sh', 'bash', 'sql',
  'json', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'xml', 'proto',
  'tf', 'tfvars', 'lock', 'md', 'log',
];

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
  { type: 'FILE_PATH', re: new RegExp(String.raw`\b[\w.-]+(?:\/[\w.-]+)+\.(?:${SOURCE_EXTENSIONS.join('|')})\b`, 'g') },
  { type: 'SERVICE_NAME', re: /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g },
];

/**
 * A hyphenated lowercase token is usually just English. Mining fourteen post-mortems
 * produced 103 "service names" of which 98 were words like real-time, third-party and
 * best-selling. Noise here is worse than silence: it flattens IDF and produces false
 * matches that are indistinguishable from real ones.
 *
 * So a hyphenated token counts as a service only when one of its parts is a word from
 * the infrastructure vocabulary. This trades recall for precision deliberately —
 * Phase 6 measures both, against a benchmark, which is where the trade gets revisited.
 */
const INFRA_WORDS: ReadonlySet<string> = new Set([
  'api', 'svc', 'service', 'services', 'server', 'gateway', 'proxy', 'router', 'lb',
  'balancer', 'ingress', 'edge', 'cdn', 'dns', 'db', 'database', 'pg', 'postgres',
  'mysql', 'redis', 'kafka', 'rabbit', 'broker', 'queue', 'stream', 'cache', 'store',
  'bucket', 'index', 'search', 'worker', 'job', 'cron', 'scheduler', 'dispatcher',
  'consumer', 'producer', 'pipeline', 'ingest', 'etl', 'sync', 'bot', 'agent',
  'sidecar', 'mesh', 'cluster', 'node', 'pool', 'shard', 'replica', 'primary',
  'standby', 'failover', 'registry', 'controller', 'operator', 'collector',
  'exporter', 'monitor', 'metrics', 'logs', 'auth', 'authz', 'authn', 'session',
  'payment', 'payments', 'billing', 'checkout', 'orders', 'order', 'cart', 'user',
  'users', 'account', 'accounts', 'notification', 'notifications', 'mail', 'email',
  'sms', 'web', 'app', 'frontend', 'backend', 'admin', 'portal', 'engine', 'core',
]);

/**
 * English prefixes. `cross-node` and `re-auth` end in an infrastructure word without
 * naming anything, and they survived the first version of this filter.
 */
const ENGLISH_PREFIXES: ReadonlySet<string> = new Set([
  're', 'cross', 'non', 'multi', 'sub', 'pre', 'post', 'self', 'well', 'semi', 'anti',
  'inter', 'intra', 'over', 'under', 'co', 'de', 'un',
]);

/**
 * The infrastructure word has to be the *last* segment — the head of the compound is
 * what names the thing. `payment-svc` and `pg-primary` qualify; `edge-case` and
 * `web-browsers` do not, because their heads are ordinary nouns.
 */
function isServiceName(raw: string): boolean {
  const parts = raw.toLowerCase().split('-');
  const head = parts[parts.length - 1] ?? '';
  const first = parts[0] ?? '';
  return INFRA_WORDS.has(head) && !ENGLISH_PREFIXES.has(first);
}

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

      // Precision filter for the noisiest type; see INFRA_WORDS.
      if (type === 'SERVICE_NAME' && !isServiceName(m[0])) continue;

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
