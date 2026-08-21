export type RedactionKind =
  | 'AWS_KEY'
  | 'JWT'
  | 'BEARER_TOKEN'
  | 'PRIVATE_KEY'
  | 'CONNECTION_STRING'
  | 'EMAIL'
  | 'IP_ADDRESS'
  | 'CARD_NUMBER';

export interface Redaction {
  kind: RedactionKind;
  count: number;
}

/**
 * Ordered widest-first: a connection string contains a password and a host, and a
 * private-key block contains base64 that would otherwise read as a token. Whichever
 * pattern claims the span first wins, so the broader shape must go first.
 */
const PATTERNS: ReadonlyArray<{ kind: RedactionKind; re: RegExp }> = [
  {
    kind: 'PRIVATE_KEY',
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { kind: 'CONNECTION_STRING', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@]+@[^\s/]+\S*/gi },
  { kind: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { kind: 'AWS_KEY', re: /\b(?:AKIA|ASIA)[A-Z0-9]{12,20}\b/g },
  { kind: 'BEARER_TOKEN', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi },
  { kind: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  // Thirteen digits minimum, so a three-part version like 2.14.3 cannot match.
  { kind: 'CARD_NUMBER', re: /\b(?:\d[ -]?){13,19}\b/g },
  { kind: 'IP_ADDRESS', re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g },
];

/**
 * Runs before text reaches Postgres, Groq or any socket (§6). The replacement keeps
 * the transcript readable and, more importantly, keeps the text a single string that
 * later offsets can index into.
 */
export function redact(text: string): { clean: string; redactions: Redaction[] } {
  let clean = text;
  const redactions: Redaction[] = [];

  for (const { kind, re } of PATTERNS) {
    let count = 0;
    clean = clean.replace(re, () => {
      count += 1;
      return `[REDACTED:${kind}]`;
    });
    if (count > 0) redactions.push({ kind, count });
  }

  return { clean, redactions };
}
