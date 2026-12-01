/**
 * Patterns and glossary for the entity types a planning call needs (TECH, IDENTIFIER,
 * METRIC, QUANTITY, VERSION, INSTANCE, HTTP_STATUS). Kept apart from regex.ts so the
 * incident-vocabulary patterns there stay readable.
 *
 * The house rule from regex.ts applies here too: noise is worse than silence. Anything
 * that is ordinary English on its own ("five minutes", "a 400 line essay", "300 shirts")
 * needs technical context in the same text before it becomes a chip.
 */

// ---------------------------------------------------------------- INSTANCE / VERSION

export const INSTANCE_RE =
  /(?<![\w.-])[a-z]\d[a-z]{0,3}(?:-flex)?\.(?:nano|micro|small|medium|large|\d*xlarge|metal)\b/gi;

/** "t3 medium" — what a speech recogniser writes when nobody says the dot. */
export const INSTANCE_SPOKEN_RE = /\bt[234][ag]?\s+(?:nano|micro|small|medium|large|xlarge)\b/gi;

// ---------------------------------------------------------------- HTTP_STATUS

/**
 * A 4xx/5xx number counts as a status only when it is said as one: after a word that
 * introduces a response ("got a 502", "with a 502", "status 503") and followed by the
 * end of a clause or a clause word. "a 500 ms budget" and "a 400 line essay" are not.
 */
export const HTTP_STATUS_RE =
  /(?<=\b(?:a|an|the|got|get|gets|getting|with|returns?|returned|returning|throws?|threw|gave|gives?|giving|status|code|http|error|saw|see|seeing)\s+(?:status\s+|code\s+|error\s+)?)[45]\d\d(?=\s*(?:[.,;:!?)\]]|$)|\s+(?:error|errors|status|response|code|on|from|when|after|again|page|instead|but|because|while|every|which)\b)/gi;

/** The status codes HTTP actually defines; "a 450" or "a 500." in small talk is not one. */
const REAL_STATUS = new Set<number>([
  ...Array.from({ length: 19 }, (_, i) => 400 + i),
  ...Array.from({ length: 6 }, (_, i) => 421 + i),
  428, 429, 431, 451,
  ...Array.from({ length: 12 }, (_, i) => 500 + i),
]);
const HTTP_CONTEXT =
  /\b(?:http|https|status|error|errors|response|responses|returns?|returned|returning|throws?|threw|webhook|endpoint|api|server|gateway|proxy|time[\s-]?out|timing out|failing|fails|failed|nginx|staging|production|prod|issue|bug|incident|alert)\b/i;

/** A real HTTP status number, in a line that is about requests or failures. */
export function acceptStatus(m: RegExpMatchArray, text: string): boolean {
  if (/^[45]xx$/i.test(m[0])) return true;
  return REAL_STATUS.has(Number(m[0])) && HTTP_CONTEXT.test(text);
}

/** "502 error", "503 service unavailable", and the class names 4xx / 5xx. */
export const HTTP_STATUS_NOUN_RE =
  /(?<![\w.])(?:[45]\d\d(?=\s+(?:error|errors|status|response|bad gateway|gateway timeout|not found|internal server error|service unavailable)\b)|[45]xx(?![\w]))/gi;

// ---------------------------------------------------------------- QUANTITY

const ONES = 'one|two|three|four|five|six|seven|eight|nine';
const TEENS = 'ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen';
const TENS = 'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
const NUM_PHRASE =
  `(?:(?:${ONES}|a)\\s+hundred|hundred|(?:${TENS})(?:[\\s-](?:${ONES}))?|${TEENS}|${ONES})`;

/** Units that mean something on their own: a number of ms or GB is never small talk. */
const HARD_UNITS = 'ms|milliseconds?|millis|gb|mb|kb|tb|gigabytes?|megabytes?';
/** Time units and "percent" are everyday English; they need technical context. */
const SOFT_UNITS = 'seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|percent';
const UNITS = `${HARD_UNITS}|${SOFT_UNITS}`;

export const QUANTITY_DIGITS_RE = new RegExp(
  String.raw`(?<![\w.])(\d+(?:\.\d+)?)\s?-?\s?(${UNITS})\b`,
  'gi',
);
export const QUANTITY_PERCENT_RE = /(?<![\w.])\d+(?:\.\d+)?\s?%/g;
export const QUANTITY_WORDS_RE = new RegExp(String.raw`\b(${NUM_PHRASE})[\s-](${UNITS})\b`, 'gi');
/** 300 and 3600 are the usual token lifetimes; bare, they only count next to expiry words. */
export const BARE_SECONDS_RE = /(?<![\w.,$])(?:300|3600)(?![\w]|[.,]\d)/g;

/** Words that make a bare 300 or 3600 a token lifetime. */
const EXPIRY_WORDS = /\b(?:expir\w*|ttl|time[\s-]?out\w*|tokens?|jwt)\b/i;

/** A few words either side of a match, so context has to be next to the number. */
function around(m: RegExpMatchArray, text: string, words: number, clause: boolean): string {
  const start = m.index ?? 0;
  const end = start + m[0].length;
  let before = text.slice(0, start);
  let after = text.slice(end);
  if (clause) {
    before = before.split(/[.?!;]/).pop() ?? '';
    after = after.split(/[.?!;]/)[0] ?? '';
  }
  const tail = before.split(/\s+/).filter(Boolean).slice(-words).join(' ');
  const head = after.split(/\s+/).filter(Boolean).slice(0, words).join(' ');
  return `${tail} ${head}`;
}

export function acceptBareSeconds(m: RegExpMatchArray, text: string): boolean {
  return EXPIRY_WORDS.test(around(m, text, 12, false));
}
const TECH_CONTEXT =
  /\b(?:ttl|expir\w*|time[\s-]?out\w*|tim(?:e|ing)\s+out|tokens?|cache\w*|latenc\w+|p\d{2}|cpu|retention|lifetime|rate[\s-]?limit\w*|throttl\w*|uptime|backoff|response time|load time|sla|slo|qps|rps)\b/i;

const HARD_UNIT_RE = new RegExp(`^(?:${HARD_UNITS})$`, 'i');

/**
 * Accept a quantity when its unit is unambiguous, or a technical word is right next to
 * it (same clause, a few words). "three days ago" and "a few seconds, we have 300
 * users" are everyday talk; "expires in one hour" and "TTL sixty seconds" are not.
 */
export function acceptQuantity(m: RegExpMatchArray, text: string): boolean {
  const unit = m[m.length - 1] ?? '';
  if (HARD_UNIT_RE.test(unit)) return true;
  const end = (m.index ?? 0) + m[0].length;
  if (/^\s*(?:ago|from now|earlier|later)\b/i.test(text.slice(end))) return false;
  return TECH_CONTEXT.test(around(m, text, 8, true));
}

const WORD_VALUES: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, a: 1,
};

function wordsToNumber(words: string): number | null {
  let total = 0;
  for (const w of words.toLowerCase().split(/[\s-]+/)) {
    if (w === 'hundred') total = (total || 1) * 100;
    else if (w in WORD_VALUES) total += WORD_VALUES[w]!;
    else return null;
  }
  return total;
}

const UNIT_NAMES: ReadonlyArray<[RegExp, string]> = [
  [/^(?:ms|milliseconds?|millis)$/i, 'ms'],
  [/^(?:seconds?|secs?)$/i, 'second'],
  [/^(?:minutes?|mins?)$/i, 'minute'],
  [/^(?:hours?|hrs?)$/i, 'hour'],
  [/^days?$/i, 'day'],
  [/^weeks?$/i, 'week'],
  [/^(?:gb|gigabytes?)$/i, 'GB'],
  [/^(?:mb|megabytes?)$/i, 'MB'],
  [/^(?:kb)$/i, 'KB'],
  [/^(?:tb)$/i, 'TB'],
  [/^percent$/i, '%'],
];

/** "sixty-second", "60 seconds" and "60 secs" all become "60 seconds". */
export function canonicalQuantity(raw: string): string {
  const text = raw.trim();
  if (/^\d+$/.test(text)) return text;
  const pct = /^(\d+(?:\.\d+)?)\s?%$/.exec(text);
  if (pct) return `${pct[1]}%`;
  const m = new RegExp(`^(.*?)[\\s-]*(${UNITS})$`, 'i').exec(text);
  if (!m) return text.toLowerCase();
  const numRaw = (m[1] ?? '').trim();
  const num = /^\d+(?:\.\d+)?$/.test(numRaw) ? numRaw : String(wordsToNumber(numRaw) ?? numRaw);
  const unit = UNIT_NAMES.find(([re]) => re.test(m[2] ?? ''))?.[1] ?? (m[2] ?? '').toLowerCase();
  if (unit === '%') return `${num}%`;
  if (unit === 'ms' || /^[A-Z]{2}$/.test(unit)) return `${num} ${unit}`;
  return `${num} ${unit}${Number(num) === 1 ? '' : 's'}`;
}

// ---------------------------------------------------------------- METRIC

export const METRIC_RE =
  /\b(?:p(?:99\.9|50|75|90|95|99)|latenc(?:y|ies)|ttl|qps|rps|tps|iops|throughput|uptime|mttr|error rate)\b/gi;

export function canonicalMetric(raw: string): string {
  const t = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (/^p\d/.test(t)) return t;
  if (/^latenc/.test(t)) return 'latency';
  return /^(?:ttl|qps|rps|tps|iops|mttr)$/.test(t) ? t.toUpperCase() : t;
}

// ---------------------------------------------------------------- IDENTIFIER

/** "user id" as ASR writes it; the code spelling is user_id. */
export const SPOKEN_ID_RE = /\b(?:user|order|customer|session|tenant|request|trace|account)[ _]id\b/gi;
/** "created at" is English until the text is about a table. */
export const AUDIT_COLUMN_RE = /\b(?:created|updated|deleted)\s+at\b/gi;
export const COLUMN_CONTEXT =
  /\b(?:index|indexes|column|field|table|composite|timestamp|sort|order by|schema|query|database|db|where)\b/i;

export function canonicalIdentifier(raw: string): string {
  const t = raw.trim();
  return /\s/.test(t) ? t.toLowerCase().replace(/\s+/g, '_') : t;
}

// ---------------------------------------------------------------- TECH

/** [canonical, alias pattern]. Multi-word entries come first so they win a contested start. */
const GLOSSARY: ReadonlyArray<readonly [string, string]> = [
  ['GitHub Actions', String.raw`github\s+actions?`],
  ['refresh token', String.raw`refresh\s+tokens?`],
  ['access token', String.raw`access\s+tokens?`],
  ['GitHub', 'github'],
  ['GitLab', 'gitlab'],
  ['Postgres', String.raw`postgres(?:ql)?|postgre`],
  ['MongoDB', String.raw`mongo\s?db|mongo`],
  ['MySQL', 'mysql'],
  ['Redis', 'redis'],
  ['Memcached', 'memcached'],
  ['DynamoDB', 'dynamodb'],
  ['Elasticsearch', 'elasticsearch'],
  ['Kafka', 'kafka'],
  ['RabbitMQ', String.raw`rabbit\s?mq`],
  ['Nginx', String.raw`nginx|engine[\s-]?x`],
  ['EC2', 'ec2'],
  ['S3', 's3'],
  ['RDS', 'rds'],
  ['SQS', 'sqs'],
  ['CloudWatch', 'cloudwatch'],
  ['AWS', 'aws'],
  ['GCP', 'gcp'],
  ['Kubernetes', String.raw`kubernetes|k8s`],
  ['Docker', 'docker'],
  ['Terraform', 'terraform'],
  ['JWT', 'jwts?'],
  ['OAuth', 'oauth'],
  ['TLS', 'tls'],
  ['DNS', 'dns'],
  ['CDN', 'cdn'],
  ['Sentry', 'sentry'],
  ['Razorpay', 'razorpay'],
  ['Stripe', 'stripe'],
  ['Cloudflare', 'cloudflare'],
  ['Datadog', 'datadog'],
  ['Grafana', 'grafana'],
  ['Prometheus', 'prometheus'],
  ['GraphQL', 'graphql'],
  ['gRPC', 'grpc'],
  ['TypeScript', 'typescript'],
  ['Node.js', String.raw`node\.?js`],
  ['Next.js', String.raw`next\.?js`],
  ['Jira', 'jira'],
  ['Vercel', 'vercel'],
  ['Supabase', 'supabase'],
  ['Firebase', 'firebase'],
];

export const TECH_RE = new RegExp(
  String.raw`(?<![\w.-])(?:${GLOSSARY.map(([, src]) => `(?:${src})`).join('|')})(?![\w-])`,
  'gi',
);

const GLOSSARY_RES = GLOSSARY.map(([name, src]) => [name, new RegExp(`^(?:${src})$`, 'i')] as const);

export function canonicalTech(raw: string): string {
  const t = raw.trim().replace(/\s+/g, ' ');
  return GLOSSARY_RES.find(([, re]) => re.test(t))?.[0] ?? t;
}
