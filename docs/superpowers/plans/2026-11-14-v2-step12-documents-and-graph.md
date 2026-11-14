# Step 12: Documents and the Knowledge Graph Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A team can upload documents into the memory its meetings already use. A decision that conflicts with a document is flagged live. The whole memory can be explored as a clickable graph.

**Architecture:**
- **Uploads:**
  - Parsed and split into passages locally; no model calls.
  - Each passage is stored as its own `knowledge_docs` row (`source = 'DOCUMENT'`) with one `PASSAGE` chunk.
  - So the existing hybrid retrieval, Q&A and live suggestions find passages unchanged.
  - A `documents` row owns its passages (`knowledge_docs.document_id … on delete cascade`).
- **Conflicts:**
  - The contradiction checker gets document passages as extra candidates.
  - Its verdicts are persisted in `memory_conflicts`.
- **Graph:** `GET /api/graph` assembles nodes and edges from existing tables with SQL. The web draws it with `d3-force` in SVG.

**Tech Stack:**
- Express raw-body upload, `unpdf` (PDF), `mammoth` (DOCX), Postgres + pgvector, local MiniLM embeddings.
- `d3-force` on the web.
- vitest, supertest, Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-14-v2-step12-documents-and-graph-design.md`

## Global Constraints

**Setup:**
- Work in `E:\clausetrace-ai\.worktrees\v2-docs-graph`, branch `v2-docs-graph`.
- The Postgres for tests runs at `localhost:5433/clausetrace_test`, the default in `apps/api/src/db/pool.ts`. Start it with `docker compose -p v2-docs-graph up -d` from the worktree.

**Running tests:**
- **Unit tests** (api, packages): from the worktree root, `pnpm exec vitest run <path>`.
- **Web tests:** run them from PowerShell with an uppercase drive:
  `Set-Location 'E:\clausetrace-ai\.worktrees\v2-docs-graph'; pnpm exec vitest run apps/web/test/<file>`.
  A lowercase `e:` loads React twice, and every hook fails with "reading 'useState'".

**Behaviour:**
- **No model calls during upload.**
- **Limits:**
  - 10 MB per file (`MAX_BYTES = 10 * 1024 * 1024`);
  - 400 passages per document (`MAX_PASSAGES = 400`);
  - passages of 150–250 words (`MIN_WORDS = 150`, `MAX_WORDS = 250`);
  - a document needs at least 20 words of text (`MIN_DOCUMENT_WORDS = 20`).
- **Refusals:** 415 `unsupported_type`, 413 `too_large`, 422 `no_text` with the message "No text found. Is it a scanned PDF?".
- **Document conflicts:** a passage is a candidate only at cosine ≥ 0.55 (`DOCUMENT_MIN_SIMILARITY = 0.55`), and at most 2 passages per decision.
- **Graph:**
  - at most 300 nodes (`MAX_NODES = 300`);
  - default window 90 days;
  - a topic is kept only when it links 2 or more nodes.

**Commits:**
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Pinned dependency versions: `unpdf@0.12.1`, `mammoth@1.8.0`, `d3-force@3.0.0`, `@types/d3-force@3.0.10`.

---

## File Structure

| File | Responsibility |
|---|---|
| `apps/api/src/documents/split.ts` | Pure: blocks → passages with locators |
| `apps/api/src/documents/parse.ts` | File name → format; bytes → blocks (PDF, DOCX, Markdown, text) |
| `apps/api/src/documents/ingest.ts` | Validate, parse, split, embed, extract entities, store; `DocumentError` |
| `db/migrations/016_documents.sql` | `DOCUMENT` source, `PASSAGE` kind, `documents`, `knowledge_docs.document_id`, `memory_conflicts` |
| `apps/api/src/db/documents.ts` | Store, list, delete documents; read passages |
| `apps/api/src/db/conflicts.ts` | Write and read `memory_conflicts` |
| `apps/api/src/db/graph.ts` | SQL that reads the graph's raw rows |
| `apps/api/src/graph/build.ts` | Pure: raw rows → nodes and edges, pruning, cap, focus |
| `apps/api/src/routes/documents.ts` | `/api/documents` routes |
| `apps/api/src/routes/graph.ts` | `/api/graph` route |
| `apps/web/src/components/DocumentsPanel.tsx` | Upload, list, delete |
| `apps/web/src/graph/GraphView.tsx`, `apps/web/src/graph/layout.ts`, `apps/web/src/graph/NodePanel.tsx` | Graph page |
| `apps/api/test/documents/pdf-fixture.ts` | Builds a tiny real PDF and DOCX in memory for tests |

---

### Task 1: Splitting documents into passages

**Files:**
- Create: `apps/api/src/documents/split.ts`
- Test: `apps/api/test/documents/split.test.ts`

**Interfaces:**
- Produces:
  - `interface Block { kind: 'heading' | 'paragraph'; text: string; page?: number }`
  - `interface Passage { text: string; locator: string }`
  - `splitPassages(blocks: Block[]): Passage[]`
  - `locatorOf(page: number | undefined, heading: string | null): string`
  - `wordCount(text: string): number`
  - `MIN_WORDS`, `MAX_WORDS`

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/test/documents/split.test.ts
import { describe, it, expect } from 'vitest';
import { splitPassages, locatorOf, wordCount, MAX_WORDS } from '../../src/documents/split.js';

const words = (n: number, w = 'word') => Array.from({ length: n }, () => w).join(' ');

describe('locatorOf', () => {
  it('names the page and the heading when there are both', () => {
    expect(locatorOf(4, 'Retention')).toBe('p. 4 · Retention');
    expect(locatorOf(undefined, 'Retention')).toBe('Retention');
    expect(locatorOf(2, null)).toBe('p. 2');
    expect(locatorOf(undefined, null)).toBe('');
  });
});

describe('splitPassages', () => {
  it('packs short paragraphs together under their heading', () => {
    const out = splitPassages([
      { kind: 'heading', text: 'Retention' },
      { kind: 'paragraph', text: words(60) },
      { kind: 'paragraph', text: words(60) },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.locator).toBe('Retention');
    expect(wordCount(out[0]!.text)).toBe(120);
  });

  it('never lets a passage cross a heading', () => {
    const out = splitPassages([
      { kind: 'heading', text: 'Logs' },
      { kind: 'paragraph', text: 'Logs are kept for 90 days.' },
      { kind: 'heading', text: 'Backups' },
      { kind: 'paragraph', text: 'Backups are kept for a year.' },
    ]);
    expect(out.map((p) => p.locator)).toEqual(['Logs', 'Backups']);
  });

  it('never lets a passage cross a page', () => {
    const out = splitPassages([
      { kind: 'paragraph', text: 'First page text.', page: 1 },
      { kind: 'paragraph', text: 'Second page text.', page: 2 },
    ]);
    expect(out.map((p) => p.locator)).toEqual(['p. 1', 'p. 2']);
  });

  it('starts a new passage once the current one reaches the minimum', () => {
    const out = splitPassages([
      { kind: 'paragraph', text: words(160) },
      { kind: 'paragraph', text: words(40) },
    ]);
    expect(out.map((p) => wordCount(p.text))).toEqual([160, 40]);
  });

  it('breaks a long paragraph at sentence ends, each piece within the limit', () => {
    const sentence = `${words(39)} end.`;
    const out = splitPassages([{ kind: 'paragraph', text: Array.from({ length: 15 }, () => sentence).join(' ') }]);
    expect(out.length).toBeGreaterThan(1);
    for (const p of out) expect(wordCount(p.text)).toBeLessThanOrEqual(MAX_WORDS);
    expect(out.reduce((n, p) => n + wordCount(p.text), 0)).toBe(600);
  });

  it('cuts a single sentence longer than the limit at word boundaries', () => {
    const out = splitPassages([{ kind: 'paragraph', text: words(600) }]);
    for (const p of out) expect(wordCount(p.text)).toBeLessThanOrEqual(MAX_WORDS);
    expect(out.reduce((n, p) => n + wordCount(p.text), 0)).toBe(600);
  });

  it('ignores empty paragraphs', () => {
    expect(splitPassages([{ kind: 'paragraph', text: '   ' }])).toEqual([]);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm exec vitest run apps/api/test/documents/split.test.ts`
Expected: FAIL, "Failed to load url ../../src/documents/split.js".

- [ ] **Step 3: Implement**

```ts
// apps/api/src/documents/split.ts

/** What a parser hands over: headings and paragraphs, in reading order, with their page if it has pages. */
export interface Block {
  kind: 'heading' | 'paragraph';
  text: string;
  page?: number;
}

/** One retrievable piece of a document, and where in it a reader would find it. */
export interface Passage {
  text: string;
  locator: string;
}

/**
 * Big enough that a passage carries a whole rule with its context, small enough that
 * the embedding is about one thing. A passage that blends two sections retrieves for neither.
 */
export const MIN_WORDS = 150;
export const MAX_WORDS = 250;

export const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

export function locatorOf(page: number | undefined, heading: string | null): string {
  const parts: string[] = [];
  if (page !== undefined) parts.push(`p. ${page}`);
  if (heading) parts.push(heading);
  return parts.join(' · ');
}

function sentences(text: string): string[] {
  const found = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g);
  return (found ?? [text]).map((s) => s.trim()).filter(Boolean);
}

function byWords(text: string): string[] {
  const w = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < w.length; i += MAX_WORDS) out.push(w.slice(i, i + MAX_WORDS).join(' '));
  return out;
}

/** A paragraph over the limit breaks at sentence ends; a sentence over it, at word boundaries. */
function pieces(paragraph: string): string[] {
  if (wordCount(paragraph) <= MAX_WORDS) return [paragraph];
  const out: string[] = [];
  let current: string[] = [];
  let count = 0;
  for (const sentence of sentences(paragraph)) {
    for (const part of wordCount(sentence) > MAX_WORDS ? byWords(sentence) : [sentence]) {
      const n = wordCount(part);
      if (count > 0 && count + n > MAX_WORDS) {
        out.push(current.join(' '));
        current = [];
        count = 0;
      }
      current.push(part);
      count += n;
    }
  }
  if (current.length > 0) out.push(current.join(' '));
  return out;
}

export function splitPassages(blocks: Block[]): Passage[] {
  const out: Passage[] = [];
  let heading: string | null = null;
  let page: number | undefined;
  let current: string[] = [];
  let count = 0;

  const flush = (): void => {
    if (current.length > 0) out.push({ text: current.join('\n\n'), locator: locatorOf(page, heading) });
    current = [];
    count = 0;
  };

  for (const block of blocks) {
    if (block.page !== page) {
      flush();
      page = block.page;
    }
    if (block.kind === 'heading') {
      flush();
      heading = block.text.trim().slice(0, 80) || null;
      continue;
    }
    for (const piece of pieces(block.text.trim())) {
      if (piece === '') continue;
      const n = wordCount(piece);
      if (count >= MIN_WORDS || (count > 0 && count + n > MAX_WORDS)) flush();
      current.push(piece);
      count += n;
    }
  }
  flush();
  return out;
}
```

- [ ] **Step 4: Run it to see it pass**

Run: `pnpm exec vitest run apps/api/test/documents/split.test.ts`
Expected: 8 passed.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/documents/split.ts apps/api/test/documents/split.test.ts
git commit -m "feat(api): split a document into passages that keep their page and heading

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Reading PDF, DOCX, Markdown and text

**Files:**
- Modify: `apps/api/package.json` (add `unpdf@0.12.1` and `mammoth@1.8.0` to dependencies)
- Create: `apps/api/src/documents/parse.ts`
- Create: `apps/api/test/documents/pdf-fixture.ts`
- Test: `apps/api/test/documents/parse.test.ts`

**Interfaces:**
- Consumes: `Block` from Task 1.
- Produces:
  - `type DocFormat = 'pdf' | 'docx' | 'markdown' | 'text'`
  - `formatOf(filename: string): DocFormat | null`
  - `mimeOf(format: DocFormat): string`
  - `toBlocks(format: DocFormat, bytes: Uint8Array): Promise<{ blocks: Block[]; pages: number | null }>`
  - Test helpers: `minimalPdf(pages: string[][]): Uint8Array` and `minimalDocx(parts: Array<{ heading?: string; text?: string }>): Promise<Uint8Array>`

- [ ] **Step 1: Add the dependencies**

Run: `pnpm --filter @clausetrace/api add unpdf@0.12.1 mammoth@1.8.0`
Expected: `apps/api/package.json` lists both, and `pnpm-lock.yaml` updates.

- [ ] **Step 2: Write the fixture builders**

The fixtures are built in memory so that no binary file is committed. The PDF is a hand-written PDF 1.4 with Helvetica text. The DOCX is a zip with the one part `word/document.xml` that mammoth needs. It is built with the `jszip` that mammoth depends on.

```ts
// apps/api/test/documents/pdf-fixture.ts
import { createRequire } from 'node:module';

/** A real, minimal PDF: one page per entry, each line drawn as text. ASCII only. */
export function minimalPdf(pages: string[][]): Uint8Array {
  const objs: string[] = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach((lines, i) => {
    const content = `BT /F1 12 Tf 14 TL 72 720 Td ${lines
      .map((l) => `(${l.replace(/[()\\]/g, '\\$&')}) Tj T*`)
      .join(' ')} ET`;
    objs[4 + i * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objs[5 + i * 2] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let n = 1; n < objs.length; n++) {
    offsets[n] = out.length;
    out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  out += offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A real, minimal DOCX: Heading1-styled headings and plain paragraphs. */
export async function minimalDocx(parts: Array<{ heading?: string; text?: string }>): Promise<Uint8Array> {
  const require = createRequire(createRequire(import.meta.url).resolve('mammoth'));
  const JSZip = require('jszip') as {
    new (): {
      file(name: string, data: string): void;
      generateAsync(o: { type: 'uint8array' }): Promise<Uint8Array>;
    };
  };
  const body = parts
    .map((p) =>
      p.heading !== undefined
        ? `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${esc(p.heading)}</w:t></w:r></w:p>`
        : `<w:p><w:r><w:t xml:space="preserve">${esc(p.text ?? '')}</w:t></w:r></w:p>`,
    )
    .join('');
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  );
  return zip.generateAsync({ type: 'uint8array' });
}
```

- [ ] **Step 3: Write the failing test**

```ts
// apps/api/test/documents/parse.test.ts
import { describe, it, expect } from 'vitest';
import { formatOf, toBlocks } from '../../src/documents/parse.js';
import { minimalPdf, minimalDocx } from './pdf-fixture.js';

const enc = (s: string) => new TextEncoder().encode(s);

describe('formatOf', () => {
  it('recognises the supported extensions, case-insensitively', () => {
    expect(formatOf('Policy.PDF')).toBe('pdf');
    expect(formatOf('spec.docx')).toBe('docx');
    expect(formatOf('runbook.md')).toBe('markdown');
    expect(formatOf('notes.markdown')).toBe('markdown');
    expect(formatOf('readme.txt')).toBe('text');
    expect(formatOf('sheet.xlsx')).toBeNull();
    expect(formatOf('noextension')).toBeNull();
  });
});

describe('toBlocks', () => {
  it('reads Markdown headings and blank-line paragraphs', async () => {
    const { blocks, pages } = await toBlocks(
      'markdown',
      enc('# Data policy\n\n## Retention\nLogs are kept\nfor 90 days.\n\nBackups for a year.\n'),
    );
    expect(pages).toBeNull();
    expect(blocks).toEqual([
      { kind: 'heading', text: 'Data policy' },
      { kind: 'heading', text: 'Retention' },
      { kind: 'paragraph', text: 'Logs are kept for 90 days.' },
      { kind: 'paragraph', text: 'Backups for a year.' },
    ]);
  });

  it('reads plain text as paragraphs', async () => {
    const { blocks } = await toBlocks('text', enc('One.\r\n\r\nTwo.'));
    expect(blocks).toEqual([
      { kind: 'paragraph', text: 'One.' },
      { kind: 'paragraph', text: 'Two.' },
    ]);
  });

  it('reads a PDF page by page', async () => {
    const pdf = minimalPdf([['Logs are kept for 90 days.'], ['Backups are kept for a year.']]);
    const { blocks, pages } = await toBlocks('pdf', pdf);
    expect(pages).toBe(2);
    expect(blocks.map((b) => b.page)).toEqual([1, 2]);
    expect(blocks[0]!.text).toContain('90 days');
    expect(blocks[1]!.text).toContain('a year');
  });

  it('reads DOCX headings and paragraphs', async () => {
    const docx = await minimalDocx([
      { heading: 'Retention' },
      { text: 'Logs are kept for 90 days & then deleted.' },
    ]);
    const { blocks, pages } = await toBlocks('docx', docx);
    expect(pages).toBeNull();
    expect(blocks).toEqual([
      { kind: 'heading', text: 'Retention' },
      { kind: 'paragraph', text: 'Logs are kept for 90 days & then deleted.' },
    ]);
  });
});
```

- [ ] **Step 4: Run it to see it fail**

Run: `pnpm exec vitest run apps/api/test/documents/parse.test.ts`
Expected: FAIL, "Failed to load url ../../src/documents/parse.js".

- [ ] **Step 5: Implement**

```ts
// apps/api/src/documents/parse.ts
import { extractText, getDocumentProxy } from 'unpdf';
import mammoth from 'mammoth';
import type { Block } from './split.js';

export type DocFormat = 'pdf' | 'docx' | 'markdown' | 'text';

const EXTENSIONS: Record<string, DocFormat> = {
  pdf: 'pdf',
  docx: 'docx',
  md: 'markdown',
  markdown: 'markdown',
  txt: 'text',
};

const MIME: Record<DocFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  markdown: 'text/markdown',
  text: 'text/plain',
};

export function formatOf(filename: string): DocFormat | null {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return null;
  return EXTENSIONS[filename.slice(dot + 1).toLowerCase()] ?? null;
}

export const mimeOf = (format: DocFormat): string => MIME[format];

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Blank lines separate paragraphs; `#` lines are headings in Markdown, text in plain text. */
function fromLines(text: string, headings: boolean): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    const t = squash(paragraph.join(' '));
    if (t !== '') blocks.push({ kind: 'paragraph', text: t });
    paragraph = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const heading = headings ? /^#{1,6}\s+(.*)$/.exec(line) : null;
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', text: squash(heading[1]!) });
    } else if (line.trim() === '') {
      flush();
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const decode = (s: string): string => s.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m);

async function fromDocx(bytes: Uint8Array): Promise<Block[]> {
  const { value: html } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });
  const blocks: Block[] = [];
  for (const m of html.matchAll(/<(h[1-6]|p|li)[^>]*>([\s\S]*?)<\/\1>/g)) {
    const text = squash(decode(m[2]!.replace(/<[^>]+>/g, ' ')));
    if (text === '') continue;
    blocks.push({ kind: m[1]!.startsWith('h') ? 'heading' : 'paragraph', text });
  }
  return blocks;
}

async function fromPdf(bytes: Uint8Array): Promise<{ blocks: Block[]; pages: number }> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  const blocks: Block[] = [];
  text.forEach((pageText, i) => {
    for (const paragraph of pageText.split(/\n\s*\n/)) {
      const t = squash(paragraph);
      if (t !== '') blocks.push({ kind: 'paragraph', text: t, page: i + 1 });
    }
  });
  return { blocks, pages: totalPages };
}

export async function toBlocks(
  format: DocFormat,
  bytes: Uint8Array,
): Promise<{ blocks: Block[]; pages: number | null }> {
  switch (format) {
    case 'pdf':
      return fromPdf(bytes);
    case 'docx':
      return { blocks: await fromDocx(bytes), pages: null };
    case 'markdown':
      return { blocks: fromLines(new TextDecoder().decode(bytes), true), pages: null };
    case 'text':
      return { blocks: fromLines(new TextDecoder().decode(bytes), false), pages: null };
  }
}
```

If TypeScript reports no default export for `mammoth`, use `import * as mammoth from 'mammoth';` instead. Both work at runtime with esModuleInterop. Keep whichever `pnpm --filter @clausetrace/api typecheck` accepts.

- [ ] **Step 6: Run it to see it pass, then typecheck**

Run: `pnpm exec vitest run apps/api/test/documents/parse.test.ts && pnpm --filter @clausetrace/api typecheck`
Expected: 5 passed; typecheck clean.

- [ ] **Step 7: Commit**

```bash
git add apps/api/package.json pnpm-lock.yaml apps/api/src/documents/parse.ts apps/api/test/documents/
git commit -m "feat(api): read PDF, DOCX, Markdown and text into headings and paragraphs

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Storing documents in the team's memory

**Files:**
- Create: `db/migrations/016_documents.sql`
- Modify: `apps/api/src/db/memory.ts` (export the existing `inTransaction`)
- Create: `apps/api/src/db/documents.ts`
- Modify:
  - `apps/api/src/retrieval/types.ts` (`DocSource` gains `'DOCUMENT'`)
  - `apps/api/src/retrieval/arms.ts` (`MATCHED_KINDS` gains `'PASSAGE'`)
  - `apps/api/src/pipeline/enrich.ts` (`document: ['DOCUMENT']`)
  - `apps/api/src/qa.ts` (`SOURCES` gains `'DOCUMENT'`)
  - `packages/shared/src/events.ts:69` (the match `source` enum gains `'DOCUMENT'`)
- Test: `apps/api/test/db/documents.test.ts`

**Interfaces:**
- Produces:
  - `interface PassageWrite { text: string; locator: string; embedding: Float32Array; entities: Array<{ type: EntityType; canonicalValue: string }> }`
  - `interface DocumentWrite { orgId: string; filename: string; mime: string; bytes: number; pages: number | null; contentHash: string; passages: PassageWrite[] }`
  - `interface DocumentRow { id: string; filename: string; mime: string; bytes: number; pages: number | null; passages: number; uploadedAt: string }`
  - `storeDocument(pool, w: DocumentWrite): Promise<{ document: DocumentRow; created: boolean }>`
  - `listDocuments(pool, orgId: string): Promise<DocumentRow[]>`
  - `deleteDocument(pool, orgId: string, id: string): Promise<boolean>`
  - `documentPassages(pool, documentId: string, limit: number): Promise<Array<{ docId: string; locator: string; text: string }>>`
  - `passageTitle(filename: string, locator: string): string`
- A stored passage is a `knowledge_docs` row with:
  - `source = 'DOCUMENT'`, `title = passageTitle(filename, locator)`;
  - `symptoms` = the passage text, so `Match.context` carries it;
  - `root_cause` = locator, `resolution` = `''`;
  - `source_url = document://<documentId>/<i>`, `document_id` set.

- [ ] **Step 1: Write the migration**

```sql
-- db/migrations/016_documents.sql
-- v2 step 12: documents join the team's memory, and conflicts are kept.
-- Enum values are only added here; one added in a transaction cannot be used until it commits.
alter type doc_source add value if not exists 'DOCUMENT';
alter type chunk_kind add value if not exists 'PASSAGE';

create table if not exists documents (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs(id) on delete cascade,
  filename      text not null,
  mime          text not null,
  bytes         integer not null,
  pages         integer null,
  passages      integer not null,
  content_hash  text not null,
  uploaded_at   timestamptz not null default now(),
  unique (org_id, content_hash)
);

-- Each passage is its own memory, owned by its document: deleting the document forgets it.
alter table knowledge_docs
  add column if not exists document_id uuid null references documents(id) on delete cascade;
create index if not exists knowledge_docs_document_idx on knowledge_docs (document_id);

create table if not exists memory_conflicts (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs(id) on delete cascade,
  meeting_id      uuid not null references meetings(id) on delete cascade,
  decision        text not null,
  segment_ids     text[] not null default '{}',
  relation        text not null check (relation in ('contradicts', 'updates')),
  reason          text not null,
  against_doc_id  uuid not null references knowledge_docs(id) on delete cascade,
  created_at      timestamptz not null default now(),
  unique (meeting_id, decision, against_doc_id)
);
create index if not exists memory_conflicts_org_idx on memory_conflicts (org_id, created_at);

alter table documents enable row level security;
alter table memory_conflicts enable row level security;

drop policy if exists documents_org_isolation on documents;
create policy documents_org_isolation on documents
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);

drop policy if exists memory_conflicts_org_isolation on memory_conflicts;
create policy memory_conflicts_org_isolation on memory_conflicts
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);
```

Check how `apps/api/src/db/migrate.ts` discovers files. If it reads every file in `db/migrations` in name order, nothing else is needed. If it keeps a list, add `016_documents.sql` to it.

- [ ] **Step 2: Write the failing test**

```ts
// apps/api/test/db/documents.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';
import {
  storeDocument,
  listDocuments,
  deleteDocument,
  documentPassages,
  passageTitle,
} from '../../src/db/documents.js';
import { search } from '../../src/retrieval/search.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;
const vec = (x: number) => {
  const v = new Float32Array(384).fill(0);
  v[0] = 1;
  v[1] = x;
  return v;
};
const embedder = { embed: async () => vec(0) };

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `documents-org-${randomUUID()}`);
  otherOrg = await createOrg(pool, `documents-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

const write = (hash: string, org = orgId) => ({
  orgId: org,
  filename: 'data-policy.md',
  mime: 'text/markdown',
  bytes: 120,
  pages: null,
  contentHash: hash,
  passages: [
    {
      text: 'Application logs are retained for 90 days and then deleted.',
      locator: 'Retention',
      embedding: vec(0),
      entities: [{ type: 'SERVICE_NAME' as const, canonicalValue: 'log-shipper' }],
    },
    { text: 'Backups are kept for one year.', locator: 'Backups', embedding: vec(0.5), entities: [] },
  ],
});

describe('passageTitle', () => {
  it('names the file and, when there is one, where in it', () => {
    expect(passageTitle('data-policy.md', 'Retention')).toBe('data-policy.md · Retention');
    expect(passageTitle('notes.txt', '')).toBe('notes.txt');
  });
});

describe('storeDocument', () => {
  it('stores each passage as a memory of the team, findable by retrieval', async () => {
    const { document, created } = await storeDocument(pool, write(randomUUID()));
    expect(created).toBe(true);
    expect(document).toMatchObject({ filename: 'data-policy.md', passages: 2, pages: null });

    const matches = await search(
      { pool, embedder },
      { situationText: 'how long are logs retained', entities: [], limit: 5, scope: { orgId, sources: ['DOCUMENT'] } },
    );
    expect(matches.map((m) => m.title)).toContain('data-policy.md · Retention');
    const retention = matches.find((m) => m.title === 'data-policy.md · Retention')!;
    expect(retention.source).toBe('DOCUMENT');
    expect(retention.context).toContain('90 days');
  });

  it('returns the existing document when the same file is uploaded again', async () => {
    const hash = randomUUID();
    const first = await storeDocument(pool, write(hash));
    const again = await storeDocument(pool, write(hash));
    expect(again.created).toBe(false);
    expect(again.document.id).toBe(first.document.id);
  });

  it('keeps one team’s documents out of another’s list and search', async () => {
    await storeDocument(pool, write(randomUUID(), otherOrg));
    const mine = await listDocuments(pool, orgId);
    const theirs = await listDocuments(pool, otherOrg);
    expect(theirs).toHaveLength(1);
    expect(mine.every((d) => !theirs.some((t) => t.id === d.id))).toBe(true);
  });
});

describe('deleteDocument', () => {
  it('forgets the document and every passage, only for its own team', async () => {
    const { document } = await storeDocument(pool, write(randomUUID()));
    expect(await deleteDocument(pool, otherOrg, document.id)).toBe(false);
    expect(await documentPassages(pool, document.id, 10)).toHaveLength(2);
    expect(await deleteDocument(pool, orgId, document.id)).toBe(true);
    expect(await documentPassages(pool, document.id, 10)).toHaveLength(0);
    const { rows } = await pool.query('select count(*)::int as n from knowledge_docs where document_id = $1', [document.id]);
    expect(rows[0].n).toBe(0);
  });
});

describe('documentPassages', () => {
  it('returns passages in document order with their locators', async () => {
    const { document } = await storeDocument(pool, write(randomUUID()));
    const passages = await documentPassages(pool, document.id, 1);
    expect(passages).toEqual([
      { docId: expect.any(String), locator: 'Retention', text: expect.stringContaining('90 days') },
    ]);
  });
});
```

- [ ] **Step 3: Run it to see it fail**

Run: `docker compose -p v2-docs-graph up -d && pnpm exec vitest run apps/api/test/db/documents.test.ts`
Expected: FAIL, "Failed to load url ../../src/db/documents.js".

- [ ] **Step 4: Implement**

In `apps/api/src/db/memory.ts`, change `async function inTransaction` to `export async function inTransaction`.

```ts
// apps/api/src/db/documents.ts
import type { Pool } from 'pg';
import type { EntityType } from '@clausetrace/extract';
import { inTransaction, refreshIdf } from './memory.js';

export interface PassageWrite {
  text: string;
  locator: string;
  embedding: Float32Array;
  entities: Array<{ type: EntityType; canonicalValue: string }>;
}

export interface DocumentWrite {
  orgId: string;
  filename: string;
  mime: string;
  bytes: number;
  pages: number | null;
  contentHash: string;
  passages: PassageWrite[];
}

export interface DocumentRow {
  id: string;
  filename: string;
  mime: string;
  bytes: number;
  pages: number | null;
  passages: number;
  uploadedAt: string;
}

const vector = (e: Float32Array): string => `[${Array.from(e).join(',')}]`;

/** What a citation shows: the file, and where in it. */
export const passageTitle = (filename: string, locator: string): string =>
  locator ? `${filename} · ${locator}` : filename;

const COLUMNS = 'id, filename, mime, bytes, pages, passages, uploaded_at';

function toRow(r: Record<string, unknown>): DocumentRow {
  return {
    id: r.id as string,
    filename: r.filename as string,
    mime: r.mime as string,
    bytes: Number(r.bytes),
    pages: r.pages === null ? null : Number(r.pages),
    passages: Number(r.passages),
    uploadedAt: new Date(r.uploaded_at as string).toISOString(),
  };
}

/** The document and all its passages land together or not at all. The same file twice is one document. */
export async function storeDocument(
  pool: Pool,
  w: DocumentWrite,
): Promise<{ document: DocumentRow; created: boolean }> {
  return inTransaction(pool, async (client) => {
    const inserted = await client.query(
      `insert into documents (org_id, filename, mime, bytes, pages, passages, content_hash)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (org_id, content_hash) do nothing
       returning ${COLUMNS}`,
      [w.orgId, w.filename, w.mime, w.bytes, w.pages, w.passages.length, w.contentHash],
    );
    if (inserted.rowCount === 0) {
      const existing = await client.query(
        `select ${COLUMNS} from documents where org_id = $1 and content_hash = $2`,
        [w.orgId, w.contentHash],
      );
      return { document: toRow(existing.rows[0]), created: false };
    }
    const document = toRow(inserted.rows[0]);

    let anyEntities = false;
    for (const [i, p] of w.passages.entries()) {
      const doc = await client.query(
        `insert into knowledge_docs
           (org_id, source, title, symptoms, root_cause, resolution, source_url, content_hash, document_id)
         values ($1, 'DOCUMENT', $2, $3, $4, '', $5, $6, $7)
         returning id`,
        [
          w.orgId,
          passageTitle(w.filename, p.locator),
          p.text,
          p.locator,
          `document://${document.id}/${i}`,
          `${w.contentHash}:${i}`,
          document.id,
        ],
      );
      const docId = doc.rows[0].id as string;
      await client.query(
        `insert into knowledge_chunks (doc_id, kind, text, embedding) values ($1, 'PASSAGE', $2, $3::vector)`,
        [docId, p.text, vector(p.embedding)],
      );
      for (const e of p.entities) {
        anyEntities = true;
        await client.query(
          `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1, $2, $3, 0)
           on conflict (doc_id, type, canonical_value) do nothing`,
          [docId, e.type, e.canonicalValue],
        );
      }
    }
    if (anyEntities) await refreshIdf(client);
    return { document, created: true };
  });
}

export async function listDocuments(pool: Pool, orgId: string): Promise<DocumentRow[]> {
  const { rows } = await pool.query(
    `select ${COLUMNS} from documents where org_id = $1 order by uploaded_at desc`,
    [orgId],
  );
  return rows.map(toRow);
}

/** Another team's id is "not there", the same as a wrong id. */
export async function deleteDocument(pool: Pool, orgId: string, id: string): Promise<boolean> {
  const res = await pool.query('delete from documents where id = $1 and org_id = $2', [id, orgId]);
  return (res.rowCount ?? 0) > 0;
}

export async function documentPassages(
  pool: Pool,
  documentId: string,
  limit: number,
): Promise<Array<{ docId: string; locator: string; text: string }>> {
  const { rows } = await pool.query(
    `select id, root_cause, symptoms from knowledge_docs
      where document_id = $1
      order by split_part(source_url, '/', 4)::int
      limit $2`,
    [documentId, limit],
  );
  return rows.map((r) => ({ docId: r.id as string, locator: r.root_cause as string, text: r.symptoms as string }));
}
```

`split_part('document://<id>/<i>', '/', 4)` is `<i>`: the parts are `document:`, `''`, `<id>`, `<i>`.

Then the one-line source changes:
- `apps/api/src/retrieval/types.ts`: `export type DocSource = 'MINED_PUBLIC' | 'SYNTHETIC' | 'AUTHORED' | 'MEETING' | 'DECISION' | 'DOCUMENT';`
- `apps/api/src/retrieval/arms.ts`: `const MATCHED_KINDS = ['SYMPTOMS', 'ROOT_CAUSE', 'SUMMARY', 'DECISION', 'PASSAGE'];`, and add to the comment above it: "Passages are what a team's own documents say."
- `apps/api/src/pipeline/enrich.ts`: replace `// Document upload is Tier 3; until then nothing is stored under it.` and `document: [],` with `document: ['DOCUMENT'],`.
- `apps/api/src/qa.ts`: `const SOURCES: DocSource[] = ['MEETING', 'DECISION', 'DOCUMENT', 'MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'];`
- `packages/shared/src/events.ts:69`: `source: z.enum(['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED', 'MEETING', 'DECISION', 'DOCUMENT']),`

- [ ] **Step 5: Run the new tests and the suites they touch**

Run: `pnpm --filter @clausetrace/shared build && pnpm exec vitest run apps/api/test/db apps/api/test/retrieval apps/api/test/qa.test.ts apps/api/test/pipeline/enrich.test.ts packages/shared`
Expected: all pass. The new file has 6 tests. A test asserting the exact `MATCHED_KINDS` or source list must be updated to include the new value; that is the only acceptable change to an existing test.

- [ ] **Step 6: Commit**

```bash
git add db/migrations/016_documents.sql apps/api/src packages/shared/src apps/api/test
git commit -m "feat(api): documents become passages in the team's memory, found by retrieval and Q&A

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Ingesting an upload, and its routes

**Files:**
- Create: `apps/api/src/documents/ingest.ts`
- Create: `apps/api/src/routes/documents.ts`
- Modify:
  - `apps/api/src/server.ts`:
    - add `documents?: DocumentIngest` to `ServerDeps`;
    - mount the routes inside the `if (deps.pool)` block;
    - add `DELETE` to `access-control-allow-methods`.
  - `apps/api/src/index.ts`: wire `documents: { ingest: (orgId, filename, bytes) => ingestDocument({ pool, embedder }, { orgId, filename, bytes }) }` into `createServer`.
- Test: `apps/api/test/documents/ingest.test.ts`, `apps/api/test/documents-endpoint.test.ts`

**Interfaces:**
- Consumes:
  - `formatOf`, `mimeOf`, `toBlocks` (Task 2);
  - `splitPassages`, `wordCount` (Task 1);
  - `storeDocument`, `listDocuments`, `deleteDocument`, `DocumentRow` (Task 3);
  - `extractEntities` from `@clausetrace/extract`.
- Produces:
  - `class DocumentError extends Error { status: 413 | 415 | 422; code: 'unsupported_type' | 'too_large' | 'no_text' }`
  - `ingestDocument(deps: { pool: Pool; embedder: { embed(t: string): Promise<Float32Array> } }, input: { orgId: string; filename: string; bytes: Uint8Array }): Promise<{ document: DocumentRow; created: boolean }>`
  - `interface DocumentIngest { ingest(orgId: string, filename: string, bytes: Uint8Array): Promise<{ document: DocumentRow; created: boolean }> }`
  - `mountDocumentRoutes(app: Express, d: { pool: Pool; ingest: DocumentIngest | undefined; orgOf: (req: Request) => string | null }): void`
- HTTP:
  - `POST /api/documents?name=<filename>[&orgId=<uuid>]`: the body is the raw file bytes. Replies 201 `{document}` when new, 200 `{document}` when already stored, 413/415/422 `{error, message}`, or 501 when ingest is not wired.
  - `GET /api/documents[?orgId=]` → `DocumentRow[]`.
  - `DELETE /api/documents/:id[?orgId=]` → 204, or 404.
  - The org comes from the token (`orgOf`); without one (development), from `?orgId=`. Otherwise 400 `invalid_org`.

- [ ] **Step 1: Write the failing ingest test**

```ts
// apps/api/test/documents/ingest.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';
import { ingestDocument, DocumentError, MAX_BYTES } from '../../src/documents/ingest.js';
import { documentPassages } from '../../src/db/documents.js';
import { minimalPdf } from './pdf-fixture.js';

let pool: Pool;
let orgId: string;
let embeds = 0;
const embedder = {
  embed: async () => {
    embeds += 1;
    return new Float32Array(384).fill(0.01);
  },
};
const enc = (s: string) => new TextEncoder().encode(s);

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `ingest-org-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = $1', [orgId]);
  await pool.end();
});

const policy = `# Data policy\n\n## Retention\nApplication logs from checkout-api are retained for 90 days, then deleted. ${randomUUID()}\n`;

describe('ingestDocument', () => {
  it('stores a Markdown file as passages, one embedding each, with entities', async () => {
    embeds = 0;
    const { document, created } = await ingestDocument({ pool, embedder }, { orgId, filename: 'data-policy.md', bytes: enc(policy) });
    expect(created).toBe(true);
    expect(document.passages).toBe(1);
    expect(embeds).toBe(1);
    const [p] = await documentPassages(pool, document.id, 5);
    expect(p!.locator).toBe('Retention');
    const { rows } = await pool.query(
      `select de.canonical_value from doc_entities de where de.doc_id = $1`,
      [p!.docId],
    );
    expect(rows.map((r) => r.canonical_value)).toContain('checkout-api');
  });

  it('records page numbers for a PDF', async () => {
    const pdf = minimalPdf([
      [`Incident runbook ${randomUUID()}`, 'Page the on-call engineer within five minutes of an alert firing.'],
      ['Escalate to the incident commander after fifteen minutes without progress.'],
    ]);
    const { document } = await ingestDocument({ pool, embedder }, { orgId, filename: 'runbook.pdf', bytes: pdf });
    expect(document.pages).toBe(2);
    const passages = await documentPassages(pool, document.id, 5);
    expect(passages.map((x) => x.locator)).toEqual(['p. 1', 'p. 2']);
  });

  it('refuses an unsupported type with 415', async () => {
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'sheet.xlsx', bytes: enc('x') })).rejects.toMatchObject({
      status: 415,
      code: 'unsupported_type',
    });
  });

  it('refuses a file over the size limit with 413', async () => {
    const big = new Uint8Array(MAX_BYTES + 1);
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'big.txt', bytes: big })).rejects.toBeInstanceOf(DocumentError);
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'big.txt', bytes: big })).rejects.toMatchObject({ status: 413 });
  });

  it('refuses a document with almost no text with 422', async () => {
    await expect(ingestDocument({ pool, embedder }, { orgId, filename: 'empty.md', bytes: enc('# Title\n\nToo short.') })).rejects.toMatchObject({
      status: 422,
      code: 'no_text',
      message: 'No text found. Is it a scanned PDF?',
    });
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm exec vitest run apps/api/test/documents/ingest.test.ts`
Expected: FAIL, "Failed to load url ../../src/documents/ingest.js".

- [ ] **Step 3: Implement ingest**

```ts
// apps/api/src/documents/ingest.ts
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { extractEntities, type EntityType } from '@clausetrace/extract';
import { formatOf, mimeOf, toBlocks } from './parse.js';
import { splitPassages, wordCount } from './split.js';
import { storeDocument, type DocumentRow, type PassageWrite } from '../db/documents.js';

export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_PASSAGES = 400;
export const MIN_DOCUMENT_WORDS = 20;

export class DocumentError extends Error {
  constructor(
    readonly status: 413 | 415 | 422,
    readonly code: 'unsupported_type' | 'too_large' | 'no_text',
    message: string,
  ) {
    super(message);
    this.name = 'DocumentError';
  }
}

export interface DocumentIngest {
  ingest(orgId: string, filename: string, bytes: Uint8Array): Promise<{ document: DocumentRow; created: boolean }>;
}

function entitiesOf(text: string): Array<{ type: EntityType; canonicalValue: string }> {
  const seen = new Map<string, { type: EntityType; canonicalValue: string }>();
  for (const e of extractEntities(text)) seen.set(`${e.type}|${e.canonicalValue}`, { type: e.type, canonicalValue: e.canonicalValue });
  return [...seen.values()];
}

/**
 * Everything here runs on this machine: no model is called, so an upload costs nothing
 * and a team's documents go nowhere but its own database.
 */
export async function ingestDocument(
  deps: { pool: Pool; embedder: { embed(text: string): Promise<Float32Array> } },
  input: { orgId: string; filename: string; bytes: Uint8Array },
): Promise<{ document: DocumentRow; created: boolean }> {
  const format = formatOf(input.filename);
  if (format === null) {
    throw new DocumentError(415, 'unsupported_type', 'Upload a PDF, Word (.docx), Markdown or text file.');
  }
  if (input.bytes.byteLength > MAX_BYTES) {
    throw new DocumentError(413, 'too_large', 'Files can be up to 10 MB.');
  }

  const { blocks, pages } = await toBlocks(format, input.bytes);
  const passages = splitPassages(blocks);
  if (passages.reduce((n, p) => n + wordCount(p.text), 0) < MIN_DOCUMENT_WORDS) {
    throw new DocumentError(422, 'no_text', 'No text found. Is it a scanned PDF?');
  }
  if (passages.length > MAX_PASSAGES) {
    throw new DocumentError(413, 'too_large', `Documents can be up to ${MAX_PASSAGES} passages (about 80,000 words).`);
  }

  const writes: PassageWrite[] = [];
  for (const p of passages) {
    writes.push({ ...p, embedding: await deps.embedder.embed(p.text), entities: entitiesOf(p.text) });
  }

  return storeDocument(deps.pool, {
    orgId: input.orgId,
    filename: input.filename.slice(0, 200),
    mime: mimeOf(format),
    bytes: input.bytes.byteLength,
    pages,
    contentHash: createHash('sha256').update(input.bytes).digest('hex'),
    passages: writes,
  });
}
```

- [ ] **Step 4: Run it to see it pass**

Run: `pnpm exec vitest run apps/api/test/documents/ingest.test.ts`
Expected: 5 passed.

- [ ] **Step 5: Write the failing endpoint test**

```ts
// apps/api/test/documents-endpoint.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg } from '../src/db/meetings.js';
import { createServer } from '../src/server.js';
import { ingestDocument } from '../src/documents/ingest.js';

let pool: Pool;
let orgId: string;
const embedder = { embed: async () => new Float32Array(384).fill(0.01) };
const text = (seed: string) =>
  `# Data policy\n\n## Retention\nApplication logs are retained for 90 days and then deleted for good. ${seed}\n`;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `documents-endpoint-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = $1', [orgId]);
  await pool.end();
});

const app = () =>
  createServer({
    pool,
    documents: { ingest: (org, filename, bytes) => ingestDocument({ pool, embedder }, { orgId: org, filename, bytes }) },
  });

describe('/api/documents', () => {
  it('uploads, lists and deletes a document', async () => {
    const body = text(randomUUID());
    const up = await request(app())
      .post(`/api/documents?name=data-policy.md&orgId=${orgId}`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from(body));
    expect(up.status).toBe(201);
    expect(up.body.document).toMatchObject({ filename: 'data-policy.md', passages: 1 });

    const again = await request(app())
      .post(`/api/documents?name=data-policy.md&orgId=${orgId}`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from(body));
    expect(again.status).toBe(200);
    expect(again.body.document.id).toBe(up.body.document.id);

    const list = await request(app()).get(`/api/documents?orgId=${orgId}`);
    expect(list.status).toBe(200);
    expect(list.body.map((d: { id: string }) => d.id)).toContain(up.body.document.id);

    const del = await request(app()).delete(`/api/documents/${up.body.document.id}?orgId=${orgId}`);
    expect(del.status).toBe(204);
    const gone = await request(app()).delete(`/api/documents/${up.body.document.id}?orgId=${orgId}`);
    expect(gone.status).toBe(404);
  });

  it('says why a file was refused', async () => {
    const res = await request(app())
      .post(`/api/documents?name=sheet.xlsx&orgId=${orgId}`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('x'));
    expect(res.status).toBe(415);
    expect(res.body).toEqual({ error: 'unsupported_type', message: expect.stringContaining('PDF') });
  });

  it('needs a file name and an org', async () => {
    expect((await request(app()).post(`/api/documents?orgId=${orgId}`).send(Buffer.from('x'))).status).toBe(400);
    expect((await request(app()).post('/api/documents?name=a.md').send(Buffer.from('x'))).status).toBe(400);
    expect((await request(app()).get('/api/documents')).status).toBe(400);
  });

  it('is 501 when ingestion is not wired', async () => {
    const res = await request(createServer({ pool }))
      .post(`/api/documents?name=a.md&orgId=${orgId}`)
      .send(Buffer.from('x'));
    expect(res.status).toBe(501);
  });

  it('allows DELETE from the browser', async () => {
    const res = await request(app()).options('/api/documents/x');
    expect(res.headers['access-control-allow-methods']).toContain('DELETE');
  });
});
```

- [ ] **Step 6: Run it to see it fail**

Run: `pnpm exec vitest run apps/api/test/documents-endpoint.test.ts`
Expected: FAIL. `createServer` has no `documents` dep, so the upload is 404.

- [ ] **Step 7: Implement the routes and mount them**

```ts
// apps/api/src/routes/documents.ts
import express, { type Express, type Request } from 'express';
import type { Pool } from 'pg';
import { deleteDocument, listDocuments } from '../db/documents.js';
import { DocumentError, MAX_BYTES, type DocumentIngest } from '../documents/ingest.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function mountDocumentRoutes(
  app: Express,
  d: { pool: Pool; ingest: DocumentIngest | undefined; orgOf: (req: Request) => string | null },
): void {
  /** The token's org; in development, with no token, the query's. */
  const orgFor = (req: Request): string | null => {
    const org = d.orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
    return UUID.test(org) ? org : null;
  };

  // The file is the body, as sent: no multipart parser, and nothing written to disk.
  // One byte over the limit is let through so ingest, not the parser, says "too large".
  const raw = express.raw({ type: () => true, limit: MAX_BYTES + 1 });

  app.post('/api/documents', raw, (req, res) => {
    if (!d.ingest) {
      res.status(501).json({ error: 'documents_not_available' });
      return;
    }
    const orgId = orgFor(req);
    const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    if (orgId === null) {
      res.status(400).json({ error: 'invalid_org' });
      return;
    }
    if (name === '' || !Buffer.isBuffer(req.body)) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const ingest = d.ingest;
    void ingest
      .ingest(orgId, name, new Uint8Array(req.body))
      .then(({ document, created }) => res.status(created ? 201 : 200).json({ document }))
      .catch((err: unknown) => {
        if (err instanceof DocumentError) {
          res.status(err.status).json({ error: err.code, message: err.message });
          return;
        }
        console.error(JSON.stringify({ msg: 'document upload failed', name }), err);
        res.status(500).json({ error: 'upload_failed' });
      });
  });

  app.get('/api/documents', (req, res) => {
    const orgId = orgFor(req);
    if (orgId === null) {
      res.status(400).json({ error: 'invalid_org' });
      return;
    }
    void listDocuments(d.pool, orgId)
      .then((docs) => res.json(docs))
      .catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.delete('/api/documents/:id', (req, res) => {
    const orgId = orgFor(req);
    if (orgId === null || !UUID.test(req.params.id)) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    void deleteDocument(d.pool, orgId, req.params.id)
      .then((ok) => (ok ? res.status(204).end() : res.status(404).json({ error: 'not_found' })))
      .catch(() => res.status(500).json({ error: 'delete_failed' }));
  });
}
```

In `apps/api/src/server.ts`:
1. `import { mountDocumentRoutes } from './routes/documents.js';` and `import type { DocumentIngest } from './documents/ingest.js';`
2. In `ServerDeps`, add:
   ```ts
   /** Turns an uploaded file into team memory. Absent, uploads are 501. */
   documents?: DocumentIngest;
   ```
3. Change `'GET,POST,PUT,PATCH,OPTIONS'` to `'GET,POST,PUT,PATCH,DELETE,OPTIONS'`.
4. Inside the block that starts `const pool = deps.pool;` at about line 382, after the `/api/action-items` routes, add:
   `mountDocumentRoutes(app, { pool, ingest: deps.documents, orgOf });`

**Important:** `app.use(express.json(...))` is global, and it only parses `application/json`, so raw uploads with other content types pass through to `express.raw`. If the auth middleware runs before routes, check that it does not reject `DELETE`.

In `apps/api/src/index.ts`, where `createServer({ ... })` is called, add the following (with `import { ingestDocument } from './documents/ingest.js';`):
```ts
documents: { ingest: (orgId, filename, bytes) => ingestDocument({ pool, embedder }, { orgId, filename, bytes }) },
```
If `embedder` can be `null` there (the corpus or model not loaded), pass `documents` only when it exists: `...(embedder ? { documents: … } : {})`.

- [ ] **Step 8: Run the tests and typecheck**

Run: `pnpm exec vitest run apps/api/test/documents apps/api/test/documents-endpoint.test.ts apps/api/test/server.test.ts apps/api/test/auth.test.ts && pnpm --filter @clausetrace/api typecheck`
Expected: all pass; typecheck clean.

- [ ] **Step 9: Commit**

```bash
git add apps/api/src apps/api/test
git commit -m "feat(api): upload, list and delete a team's documents

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Flagging decisions that conflict with documents, and keeping every conflict

**Files:**
- Modify: `packages/shared/src/events.ts` (`ContradictionEventSchema.previous` gains `kind`, `locator` and `excerpt`)
- Modify: `apps/api/src/pipeline/contradict.ts`
- Create: `apps/api/src/db/conflicts.ts`
- Modify: `apps/api/src/index.ts` (candidate search adds documents; persist conflicts)
- Test:
  - `apps/api/test/pipeline/contradict.test.ts` (add cases; read it first for its `FakeLlm` pattern);
  - `apps/api/test/db/conflicts.test.ts`.

**Interfaces:**
- Consumes: `Match` (`source`, `title`, `context`, `rootCause`, `docId`, `createdAt`, `meetingId`, `score`) from retrieval. For a passage, `context` is the text and `rootCause` is the locator (Task 3).
- Produces:
  - `previous` gains `kind: 'decision' | 'document'` (default `'decision'`), `locator: string | null` (default `null`) and `excerpt: string | null` (default `null`). The defaults keep old events valid.
  - In the checker deps, `similarDocuments?: (text: string) => Promise<Match[]>`.
  - `DOCUMENT_MIN_SIMILARITY = 0.55` and `DOCUMENT_CANDIDATES = 2`, exported from `contradict.ts`.
  - `recordConflict(pool, c: { orgId: string; meetingId: string; decision: string; segmentIds: string[]; relation: 'contradicts' | 'updates'; reason: string; againstDocId: string }): Promise<void>` (idempotent).
  - `conflictsForMeeting(pool, meetingId: string): Promise<Array<{ decision: string; relation: string; reason: string; againstDocId: string }>>`

- [ ] **Step 1: Extend the event schema**

In `packages/shared/src/events.ts`, replace the `previous` object of `ContradictionEventSchema` with:

```ts
  previous: z.object({
    docId: z.string().min(1),
    title: z.string(),
    date: z.string(),
    meetingId: z.string().nullable(),
    /** A past decision, or a passage of one of the team's documents. */
    kind: z.enum(['decision', 'document']).default('decision'),
    /** Where in the document: "p. 4 · Retention". Null for a decision. */
    locator: z.string().nullable().default(null),
    /** The passage's words, so the room reads what it is contradicting. */
    excerpt: z.string().nullable().default(null),
  }),
```

Run: `pnpm --filter @clausetrace/shared build && pnpm exec vitest run packages/shared`
Expected: pass.

- [ ] **Step 2: Write the failing checker tests**

Read `apps/api/test/pipeline/contradict.test.ts` first and reuse its fake LLM and `match()` helper, if it has them. Add:

```ts
describe('documents', () => {
  const passage = (score: number) => ({
    docId: 'passage-1',
    title: 'data-policy.md · Retention',
    resolution: '',
    rootCause: 'Retention',
    context: 'Application logs are retained for 90 days.',
    source: 'DOCUMENT' as const,
    sourceUrl: 'document://d/0',
    meetingId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    score,
    signals: { entity: null, lexical: null, semantic: score },
  });

  it('weighs a close document passage, and names the document in the event', async () => {
    const prompts: string[] = [];
    const events: ContradictionEvent[] = [];
    const llm = {
      complete: async (req: { messages: Array<{ content: string }> }) => {
        prompts.push(req.messages.map((m) => m.content).join('\n'));
        return { text: JSON.stringify({ verdicts: [{ n: 1, relation: 'contradicts', reason: 'The policy says 90 days.' }] }), model: 'fake' };
      },
    };
    const checker = createContradictionChecker({
      meetingId: MEETING_ID,
      llm: llm as never,
      similarDecisions: async () => [],
      similarDocuments: async () => [passage(0.71)],
      emit: (e) => events.push(e),
    });
    await checker.check({ decisions: [{ text: 'Delete logs after 7 days', segmentIds: ['s1'] }], action_items: [] } as never);
    expect(prompts[0]).toContain('documented rules');
    expect(prompts[0]).toContain('Application logs are retained for 90 days.');
    expect(events).toHaveLength(1);
    expect(events[0]!.previous).toMatchObject({
      docId: 'passage-1',
      kind: 'document',
      locator: 'Retention',
      excerpt: 'Application logs are retained for 90 days.',
    });
  });

  it('ignores passages below the similarity floor, and calls no model when nothing is left', async () => {
    let calls = 0;
    const checker = createContradictionChecker({
      meetingId: MEETING_ID,
      llm: { complete: async () => { calls += 1; return { text: '{"verdicts":[]}', model: 'fake' }; } } as never,
      similarDecisions: async () => [],
      similarDocuments: async () => [passage(0.4)],
      emit: () => undefined,
    });
    await checker.check({ decisions: [{ text: 'Delete logs after 7 days', segmentIds: ['s1'] }], action_items: [] } as never);
    expect(calls).toBe(0);
  });
});
```

Adapt the names `MEETING_ID`, the `llm.complete` shape and the return fields to what the existing test file and `@clausetrace/llm`'s `Llm` interface use. The assertions stay as written.

- [ ] **Step 3: Run it to see it fail**

Run: `pnpm exec vitest run apps/api/test/pipeline/contradict.test.ts`
Expected: the new cases FAIL. The prompt lacks "documented rules", and `previous.kind` is undefined.

- [ ] **Step 4: Implement in the checker**

In `apps/api/src/pipeline/contradict.ts`:

```ts
export interface ContradictionCheckerDeps {
  // ...existing fields...
  /** The team's nearest document passages to this text. Absent: decisions only. */
  similarDocuments?: (text: string) => Promise<Match[]>;
}

/** A passage this far from the decision is about something else; weighing it costs a call for nothing. */
export const DOCUMENT_MIN_SIMILARITY = 0.55;
export const DOCUMENT_CANDIDATES = 2;
```

Change the first prompt line to:
`'You compare a decision a team just made with decisions it made before and with rules written in its documents.',`

In `checkOne`, replace how candidates are gathered and listed:

```ts
    const decisions = (await deps.similarDecisions(decision.text)).slice(0, CANDIDATES);
    const documents = deps.similarDocuments
      ? (await deps.similarDocuments(decision.text))
          .filter((m) => (m.signals.semantic ?? m.score) >= DOCUMENT_MIN_SIMILARITY)
          .slice(0, DOCUMENT_CANDIDATES)
      : [];
    const candidates = [...decisions, ...documents];
    if (candidates.length === 0) return;

    const earlier = candidates
      .map((m, i) =>
        m.source === 'DOCUMENT'
          ? `[${i + 1}] From ${m.title}: "${m.context}"`
          : `[${i + 1}] ${m.title} (${m.createdAt.slice(0, 10)})`,
      )
      .join('\n');
```

and use the user message `New decision: ${decision.text}\n\nEarlier decisions and documented rules:\n${earlier}`.

In the emitted event's `previous`, add:

```ts
          kind: previous.source === 'DOCUMENT' ? 'document' : 'decision',
          locator: previous.source === 'DOCUMENT' ? previous.rootCause || null : null,
          excerpt: previous.source === 'DOCUMENT' ? previous.context : null,
```

`signals.semantic` holds the cosine from the semantic arm. Check `apps/api/src/retrieval/rrf.ts` to confirm that `fuse` copies each arm's raw score into `signals`. If it stores ranks instead, call `semanticArm` directly in `similarDocuments` (Step 7) and map the results to `Match` with `score` = cosine. Either way, the threshold must be compared with a cosine.

- [ ] **Step 5: Run the checker tests to see them pass**

Run: `pnpm exec vitest run apps/api/test/pipeline/contradict.test.ts`
Expected: all pass, old and new.

- [ ] **Step 6: Conflicts table: failing test, then implementation**

```ts
// apps/api/test/db/conflicts.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { recordConflict, conflictsForMeeting } from '../../src/db/conflicts.js';
import { writeDecisionDocs } from '../../src/db/memory.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `conflicts-org-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from knowledge_docs where org_id = $1', [orgId]);
  await pool.end();
});

describe('memory_conflicts', () => {
  it('keeps a conflict once, however often it is reported', async () => {
    const earlier = await createMeeting(pool, { orgId, title: 'Before', severity: 'SEV-3', type: 'planning' });
    await writeDecisionDocs(pool, {
      meetingId: earlier,
      orgId,
      meetingTitle: 'Before',
      decisions: [{ text: 'Keep logs for 90 days', embedding: new Float32Array(384).fill(0.01) }],
    });
    const { rows } = await pool.query("select id from knowledge_docs where meeting_id = $1 and source = 'DECISION'", [earlier]);
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3', type: 'planning' });
    const c = {
      orgId,
      meetingId: now,
      decision: 'Delete logs after 7 days',
      segmentIds: ['s1'],
      relation: 'contradicts' as const,
      reason: 'Earlier it was 90 days.',
      againstDocId: rows[0].id as string,
    };
    await recordConflict(pool, c);
    await recordConflict(pool, c);
    expect(await conflictsForMeeting(pool, now)).toEqual([
      { decision: c.decision, relation: 'contradicts', reason: c.reason, againstDocId: c.againstDocId },
    ]);
  });
});
```

```ts
// apps/api/src/db/conflicts.ts
import type { Pool } from 'pg';

export interface ConflictWrite {
  orgId: string;
  meetingId: string;
  decision: string;
  segmentIds: string[];
  relation: 'contradicts' | 'updates';
  reason: string;
  againstDocId: string;
}

/** A conflict outlives the meeting that raised it: the graph and the history read it here. */
export async function recordConflict(pool: Pool, c: ConflictWrite): Promise<void> {
  await pool.query(
    `insert into memory_conflicts (org_id, meeting_id, decision, segment_ids, relation, reason, against_doc_id)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (meeting_id, decision, against_doc_id) do nothing`,
    [c.orgId, c.meetingId, c.decision, c.segmentIds, c.relation, c.reason, c.againstDocId],
  );
}

export async function conflictsForMeeting(
  pool: Pool,
  meetingId: string,
): Promise<Array<{ decision: string; relation: string; reason: string; againstDocId: string }>> {
  const { rows } = await pool.query(
    `select decision, relation, reason, against_doc_id from memory_conflicts
      where meeting_id = $1 order by created_at`,
    [meetingId],
  );
  return rows.map((r) => ({
    decision: r.decision as string,
    relation: r.relation as string,
    reason: r.reason as string,
    againstDocId: r.against_doc_id as string,
  }));
}
```

Run: `pnpm exec vitest run apps/api/test/db/conflicts.test.ts`
Expected: 1 passed.

- [ ] **Step 7: Wire it in `apps/api/src/index.ts`**

In the `createContradictionChecker({...})` call, at about line 193, add beside `similarDecisions`:

```ts
        similarDocuments: async (text) => {
          const meeting = await getMeeting(pool, meetingId);
          if (meeting === null) return [];
          return search(
            { pool, embedder },
            { situationText: text, entities: [], limit: 2, scope: { orgId: meeting.orgId, sources: ['DOCUMENT'] } },
          );
        },
```

In `broadcast` (about line 106), where `memory:contradiction` events are collected, persist them too:

```ts
  if (event.type === 'memory:contradiction') {
    contradictions.set(event.meetingId, [...(contradictions.get(event.meetingId) ?? []), event]);
    void getMeeting(pool, event.meetingId)
      .then((m) =>
        m === null
          ? undefined
          : recordConflict(pool, {
              orgId: m.orgId,
              meetingId: event.meetingId,
              decision: event.decision,
              segmentIds: event.segmentIds,
              relation: event.relation,
              reason: event.reason,
              againstDocId: event.previous.docId,
            }),
      )
      .catch((err) => console.error(JSON.stringify({ msg: 'conflict not recorded', meetingId: event.meetingId }), err));
  }
```

with `import { recordConflict } from './db/conflicts.js';`.

- [ ] **Step 8: Run the api suite and typecheck**

Run: `pnpm --filter @clausetrace/api typecheck && pnpm exec vitest run apps/api packages/shared`
Expected: all pass.

- [ ] **Step 9: Commit**

```bash
git add packages/shared/src apps/api/src apps/api/test
git commit -m "feat(api): flag a decision that conflicts with a team document, and keep every conflict

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: The knowledge graph API

**Files:**
- Create: `apps/api/src/graph/build.ts` (pure)
- Create: `apps/api/src/db/graph.ts` (SQL)
- Create: `apps/api/src/routes/graph.ts`
- Modify: `apps/api/src/server.ts` (mount `mountGraphRoutes(app, { pool, orgOf })` beside the document routes)
- Test: `apps/api/test/graph/build.test.ts`, `apps/api/test/graph-endpoint.test.ts`

**Interfaces:**
- Produces, in `build.ts`:

  ```ts
  export type NodeType = 'person' | 'meeting' | 'decision' | 'action' | 'document' | 'topic';
  export type EdgeType = 'spoke_in' | 'decided_in' | 'owns' | 'action_of' | 'mentions' | 'contradicts' | 'updates';
  export interface Evidence { label: string; text: string }
  export interface GraphNode { id: string; type: NodeType; label: string; date?: string; meetingId?: string; documentId?: string; evidence: Evidence[] }
  export interface GraphEdge { source: string; target: string; type: EdgeType; reason?: string }
  export interface Graph { nodes: GraphNode[]; edges: GraphEdge[]; truncated: boolean }
  export interface GraphRows {
    meetings: Array<{ id: string; title: string; createdAt: string; summary: string | null }>;
    speakers: Array<{ meetingId: string; speaker: string; lines: number }>;
    decisions: Array<{ id: string; meetingId: string; text: string; createdAt: string; lines: Array<{ speaker: string | null; text: string }> }>;
    actions: Array<{ id: string; meetingId: string; text: string; owner: string | null; status: string }>;
    documents: Array<{ id: string; filename: string; uploadedAt: string; passages: Array<{ locator: string; text: string }> }>;
    mentions: Array<{ from: { kind: 'meeting' | 'document'; id: string }; type: string; value: string }>;
    conflicts: Array<{ meetingId: string; decision: string; relation: 'contradicts' | 'updates'; reason: string; against: { kind: 'decision'; meetingId: string; text: string } | { kind: 'document'; documentId: string; locator: string; text: string } }>;
  }
  export const MAX_NODES = 300;
  export function buildGraph(rows: GraphRows, opts?: { focus?: string; maxNodes?: number }): Graph
  ```

- Produces, in `db/graph.ts`: `readGraphRows(pool, orgId: string, days: number): Promise<GraphRows>`.
- HTTP: `GET /api/graph?days=90&focus=<nodeId>[&orgId=]` → `Graph`. `days` is clamped to 1–365, default 90. 400 `invalid_org`.
- **Ids:**
  - `person:<name lower-cased, trimmed>`
  - `meeting:<id>`, `decision:<decisions.id>`, `action:<action_items.id>`, `document:<documents.id>`
  - `topic:<type>:<value>`
- **Conflict edges** run from `decision:<id of the decision in that meeting with that text>` to either a decision node (matched by meeting and text) or `document:<id>`. A conflict whose decision node is missing is dropped.

- [ ] **Step 1: Write the failing pure test**

```ts
// apps/api/test/graph/build.test.ts
import { describe, it, expect } from 'vitest';
import { buildGraph, type GraphRows } from '../../src/graph/build.js';

const rows = (): GraphRows => ({
  meetings: [
    { id: 'm1', title: 'Retention planning', createdAt: '2026-11-01T10:00:00Z', summary: 'Agreed log retention.' },
    { id: 'm2', title: 'Cost review', createdAt: '2026-11-10T10:00:00Z', summary: null },
  ],
  speakers: [
    { meetingId: 'm1', speaker: 'Priya', lines: 5 },
    { meetingId: 'm2', speaker: 'priya ', lines: 3 },
    { meetingId: 'm2', speaker: 'Arjun', lines: 2 },
  ],
  decisions: [
    { id: 'd1', meetingId: 'm1', text: 'Keep logs for 90 days', createdAt: '2026-11-01T10:05:00Z', lines: [{ speaker: 'Priya', text: "Let's keep them 90 days." }] },
    { id: 'd2', meetingId: 'm2', text: 'Delete logs after 7 days', createdAt: '2026-11-10T10:05:00Z', lines: [] },
  ],
  actions: [{ id: 'a1', meetingId: 'm2', text: 'Change the log TTL', owner: 'Arjun', status: 'open' }],
  documents: [{ id: 'doc1', filename: 'data-policy.md', uploadedAt: '2026-10-20T00:00:00Z', passages: [{ locator: 'Retention', text: 'Logs are retained for 90 days.' }] }],
  mentions: [
    { from: { kind: 'meeting', id: 'm1' }, type: 'SERVICE_NAME', value: 'log-shipper' },
    { from: { kind: 'document', id: 'doc1' }, type: 'SERVICE_NAME', value: 'log-shipper' },
    { from: { kind: 'meeting', id: 'm2' }, type: 'SERVICE_NAME', value: 'billing-api' },
  ],
  conflicts: [
    { meetingId: 'm2', decision: 'Delete logs after 7 days', relation: 'contradicts', reason: 'Earlier: 90 days.', against: { kind: 'decision', meetingId: 'm1', text: 'Keep logs for 90 days' } },
    { meetingId: 'm2', decision: 'Delete logs after 7 days', relation: 'contradicts', reason: 'Policy says 90 days.', against: { kind: 'document', documentId: 'doc1', locator: 'Retention', text: 'Logs are retained for 90 days.' } },
  ],
});

const ids = (g: ReturnType<typeof buildGraph>) => g.nodes.map((n) => n.id).sort();
const edge = (g: ReturnType<typeof buildGraph>, s: string, t: string) => g.edges.find((e) => e.source === s && e.target === t);

describe('buildGraph', () => {
  it('turns people, meetings, decisions, actions, documents and shared topics into nodes', () => {
    const g = buildGraph(rows());
    expect(ids(g)).toEqual(
      [
        'action:a1', 'decision:d1', 'decision:d2', 'document:doc1', 'meeting:m1', 'meeting:m2',
        'person:arjun', 'person:priya', 'topic:SERVICE_NAME:log-shipper',
      ].sort(),
    );
    expect(g.truncated).toBe(false);
  });

  it('merges a person across meetings whatever the case or spacing of their name', () => {
    const g = buildGraph(rows());
    expect(edge(g, 'person:priya', 'meeting:m1')?.type).toBe('spoke_in');
    expect(edge(g, 'person:priya', 'meeting:m2')?.type).toBe('spoke_in');
    expect(g.nodes.find((n) => n.id === 'person:priya')?.label).toBe('Priya');
  });

  it('links decisions, actions and owners to their meetings', () => {
    const g = buildGraph(rows());
    expect(edge(g, 'decision:d1', 'meeting:m1')?.type).toBe('decided_in');
    expect(edge(g, 'action:a1', 'meeting:m2')?.type).toBe('action_of');
    expect(edge(g, 'person:arjun', 'action:a1')?.type).toBe('owns');
  });

  it('drops a topic that links only one thing', () => {
    expect(ids(buildGraph(rows()))).not.toContain('topic:SERVICE_NAME:billing-api');
  });

  it('draws conflicts to the earlier decision and to the document, with their reasons', () => {
    const g = buildGraph(rows());
    expect(edge(g, 'decision:d2', 'decision:d1')).toMatchObject({ type: 'contradicts', reason: 'Earlier: 90 days.' });
    expect(edge(g, 'decision:d2', 'document:doc1')).toMatchObject({ type: 'contradicts', reason: 'Policy says 90 days.' });
  });

  it('carries evidence a person can read', () => {
    const g = buildGraph(rows());
    expect(g.nodes.find((n) => n.id === 'decision:d1')?.evidence).toEqual([{ label: 'Priya', text: "Let's keep them 90 days." }]);
    expect(g.nodes.find((n) => n.id === 'document:doc1')?.evidence).toEqual([{ label: 'Retention', text: 'Logs are retained for 90 days.' }]);
  });

  it('caps the node count, dropping topics first, then the oldest meetings with their decisions and actions', () => {
    const g = buildGraph(rows(), { maxNodes: 6 });
    expect(g.truncated).toBe(true);
    expect(g.nodes.length).toBeLessThanOrEqual(6);
    expect(ids(g)).not.toContain('topic:SERVICE_NAME:log-shipper');
    expect(ids(g)).toContain('meeting:m2');
    expect(ids(g)).not.toContain('meeting:m1');
    expect(ids(g)).not.toContain('decision:d1');
    for (const e of g.edges) {
      expect(ids(g)).toContain(e.source);
      expect(ids(g)).toContain(e.target);
    }
  });

  it('with a focus, returns that node and its neighbours two hops out', () => {
    const g = buildGraph(rows(), { focus: 'action:a1' });
    expect(ids(g)).toEqual(['action:a1', 'decision:d2', 'meeting:m2', 'person:arjun', 'person:priya'].sort());
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm exec vitest run apps/api/test/graph/build.test.ts`
Expected: FAIL, "Failed to load url ../../src/graph/build.js".

- [ ] **Step 3: Implement `build.ts`**

```ts
// apps/api/src/graph/build.ts
export type NodeType = 'person' | 'meeting' | 'decision' | 'action' | 'document' | 'topic';
export type EdgeType = 'spoke_in' | 'decided_in' | 'owns' | 'action_of' | 'mentions' | 'contradicts' | 'updates';

export interface Evidence { label: string; text: string }
export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  date?: string;
  meetingId?: string;
  documentId?: string;
  evidence: Evidence[];
}
export interface GraphEdge { source: string; target: string; type: EdgeType; reason?: string }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[]; truncated: boolean }

export interface GraphRows {
  meetings: Array<{ id: string; title: string; createdAt: string; summary: string | null }>;
  speakers: Array<{ meetingId: string; speaker: string; lines: number }>;
  decisions: Array<{ id: string; meetingId: string; text: string; createdAt: string; lines: Array<{ speaker: string | null; text: string }> }>;
  actions: Array<{ id: string; meetingId: string; text: string; owner: string | null; status: string }>;
  documents: Array<{ id: string; filename: string; uploadedAt: string; passages: Array<{ locator: string; text: string }> }>;
  mentions: Array<{ from: { kind: 'meeting' | 'document'; id: string }; type: string; value: string }>;
  conflicts: Array<{
    meetingId: string;
    decision: string;
    relation: 'contradicts' | 'updates';
    reason: string;
    against:
      | { kind: 'decision'; meetingId: string; text: string }
      | { kind: 'document'; documentId: string; locator: string; text: string };
  }>;
}

/** Past this a force layout is a hairball, not a picture. */
export const MAX_NODES = 300;

const personId = (name: string): string => `person:${name.trim().toLowerCase()}`;

export function buildGraph(rows: GraphRows, opts: { focus?: string; maxNodes?: number } = {}): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const add = (n: GraphNode): void => {
    if (!nodes.has(n.id)) nodes.set(n.id, n);
  };
  const link = (source: string, target: string, type: EdgeType, reason?: string): void => {
    if (!edges.some((e) => e.source === source && e.target === target && e.type === type)) {
      edges.push(reason === undefined ? { source, target, type } : { source, target, type, reason });
    }
  };
  const person = (name: string): string => {
    const id = personId(name);
    add({ id, type: 'person', label: name.trim(), evidence: [] });
    return id;
  };

  for (const m of rows.meetings) {
    add({ id: `meeting:${m.id}`, type: 'meeting', label: m.title, date: m.createdAt, meetingId: m.id, evidence: m.summary ? [{ label: 'Summary', text: m.summary }] : [] });
  }
  for (const s of rows.speakers) {
    if (s.speaker.trim() === '' || !nodes.has(`meeting:${s.meetingId}`)) continue;
    link(person(s.speaker), `meeting:${s.meetingId}`, 'spoke_in');
  }
  const decisionByText = new Map<string, string>();
  for (const d of rows.decisions) {
    const id = `decision:${d.id}`;
    add({ id, type: 'decision', label: d.text, date: d.createdAt, meetingId: d.meetingId, evidence: d.lines.map((l) => ({ label: l.speaker ?? 'Someone', text: l.text })) });
    decisionByText.set(`${d.meetingId}|${d.text}`, id);
    link(id, `meeting:${d.meetingId}`, 'decided_in');
  }
  for (const a of rows.actions) {
    const id = `action:${a.id}`;
    add({ id, type: 'action', label: a.text, meetingId: a.meetingId, evidence: [{ label: 'Status', text: a.status }] });
    link(id, `meeting:${a.meetingId}`, 'action_of');
    if (a.owner && a.owner.trim() !== '') link(person(a.owner), id, 'owns');
  }
  for (const doc of rows.documents) {
    add({ id: `document:${doc.id}`, type: 'document', label: doc.filename, date: doc.uploadedAt, documentId: doc.id, evidence: doc.passages.map((p) => ({ label: p.locator || doc.filename, text: p.text })) });
  }

  // A topic earns a node only by joining two things; one mention is noise.
  const topicLinks = new Map<string, Set<string>>();
  for (const m of rows.mentions) {
    const from = `${m.from.kind}:${m.from.id}`;
    if (!nodes.has(from)) continue;
    const id = `topic:${m.type}:${m.value}`;
    topicLinks.set(id, (topicLinks.get(id) ?? new Set()).add(from));
  }
  for (const [id, froms] of topicLinks) {
    if (froms.size < 2) continue;
    add({ id, type: 'topic', label: id.split(':').slice(2).join(':'), evidence: [] });
    for (const from of froms) link(from, id, 'mentions');
  }

  for (const c of rows.conflicts) {
    const from = decisionByText.get(`${c.meetingId}|${c.decision}`);
    const to = c.against.kind === 'decision' ? decisionByText.get(`${c.against.meetingId}|${c.against.text}`) : `document:${c.against.documentId}`;
    if (from === undefined || to === undefined || !nodes.has(to)) continue;
    link(from, to, c.relation, c.reason);
  }

  let kept = [...nodes.values()];
  let truncated = false;

  if (opts.focus !== undefined && nodes.has(opts.focus)) {
    // A frontier per hop, so one pass over the edges cannot reach further than one hop.
    const near = new Set([opts.focus]);
    let frontier = new Set([opts.focus]);
    for (let hop = 0; hop < 2; hop++) {
      const next = new Set<string>();
      for (const e of edges) {
        if (frontier.has(e.source) && !near.has(e.target)) next.add(e.target);
        if (frontier.has(e.target) && !near.has(e.source)) next.add(e.source);
      }
      for (const id of next) near.add(id);
      frontier = next;
    }
    kept = kept.filter((n) => near.has(n.id));
  }

  const max = opts.maxNodes ?? MAX_NODES;
  if (kept.length > max) {
    truncated = true;
    kept = kept.filter((n) => n.type !== 'topic');
    // Oldest meetings go first, taking their decisions and actions with them.
    const meetingsOldestFirst = kept.filter((n) => n.type === 'meeting').sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
    for (const m of meetingsOldestFirst) {
      if (kept.length <= max) break;
      kept = kept.filter((n) => n.id !== m.id && n.meetingId !== m.meetingId);
    }
    // People left with no meeting or action are dropped with them.
    const linked = new Set(edges.filter((e) => kept.some((n) => n.id === e.target)).map((e) => e.source));
    kept = kept.filter((n) => n.type !== 'person' || linked.has(n.id));
    kept = kept.slice(0, max);
  }

  const ids = new Set(kept.map((n) => n.id));
  return { nodes: kept, edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)), truncated };
}
```

The focus test walks from `action:a1`:
- hop 1 reaches `meeting:m2` and `person:arjun`;
- hop 2 reaches `decision:d2` and `person:priya`.

`decision:d1` is three hops away, so it is left out.

- [ ] **Step 4: Run it to see it pass**

Run: `pnpm exec vitest run apps/api/test/graph/build.test.ts`
Expected: 8 passed.

- [ ] **Step 5: Implement the SQL, the route, and the endpoint test**

```ts
// apps/api/src/db/graph.ts
import type { Pool } from 'pg';
import type { GraphRows } from '../graph/build.js';

/** Everything the graph is drawn from, for one team and one window of time. */
export async function readGraphRows(pool: Pool, orgId: string, days: number): Promise<GraphRows> {
  const since = `now() - make_interval(days => $2::int)`;
  const [meetings, speakers, decisions, actions, documents, meetingMentions, documentMentions, conflicts] = await Promise.all([
    pool.query(
      `select m.id, m.title, m.created_at, s.summary
         from meetings m left join meeting_summaries s on s.meeting_id = m.id
        where m.org_id = $1 and m.created_at >= ${since}`,
      [orgId, days],
    ),
    pool.query(
      `select t.meeting_id, t.speaker, count(*)::int as lines
         from transcript_segments t join meetings m on m.id = t.meeting_id
        where m.org_id = $1 and m.created_at >= ${since} and t.speaker is not null and t.is_final
        group by t.meeting_id, t.speaker`,
      [orgId, days],
    ),
    pool.query(
      `select d.id, d.meeting_id, d.text, d.created_at,
              coalesce((select json_agg(json_build_object('speaker', t.speaker, 'text', t.text) order by t.seq)
                          from transcript_segments t
                         where t.meeting_id = d.meeting_id
                           and (t.id::text = any(d.segment_ids) or t.external_id = any(d.segment_ids))), '[]') as lines
         from decisions d
        where d.org_id = $1 and d.created_at >= ${since}`,
      [orgId, days],
    ),
    pool.query(
      `select id, meeting_id, text, owner, status from action_items
        where org_id = $1 and created_at >= ${since}`,
      [orgId, days],
    ),
    pool.query(
      `select doc.id, doc.filename, doc.uploaded_at,
              coalesce((select json_agg(json_build_object('locator', k.root_cause, 'text', k.symptoms)
                                        order by split_part(k.source_url, '/', 4)::int)
                          from (select * from knowledge_docs where document_id = doc.id
                                 order by split_part(source_url, '/', 4)::int limit 3) k), '[]') as passages
         from documents doc where doc.org_id = $1`,
      [orgId],
    ),
    pool.query(
      `select distinct e.meeting_id, e.type::text as type, e.canonical_value
         from entities e join meetings m on m.id = e.meeting_id
        where m.org_id = $1 and m.created_at >= ${since}`,
      [orgId, days],
    ),
    pool.query(
      `select distinct k.document_id, de.type::text as type, de.canonical_value
         from doc_entities de join knowledge_docs k on k.id = de.doc_id
        where k.org_id = $1 and k.document_id is not null`,
      [orgId],
    ),
    pool.query(
      `select c.meeting_id, c.decision, c.relation, c.reason,
              k.source::text as against_source, k.meeting_id as against_meeting, k.resolution as against_decision,
              k.document_id as against_document, k.root_cause as against_locator, k.symptoms as against_text
         from memory_conflicts c join knowledge_docs k on k.id = c.against_doc_id
        where c.org_id = $1 and c.created_at >= ${since}`,
      [orgId, days],
    ),
  ]);

  return {
    meetings: meetings.rows.map((r) => ({ id: r.id, title: r.title, createdAt: new Date(r.created_at).toISOString(), summary: r.summary ?? null })),
    speakers: speakers.rows.map((r) => ({ meetingId: r.meeting_id, speaker: r.speaker, lines: r.lines })),
    decisions: decisions.rows.map((r) => ({ id: r.id, meetingId: r.meeting_id, text: r.text, createdAt: new Date(r.created_at).toISOString(), lines: r.lines })),
    actions: actions.rows.map((r) => ({ id: r.id, meetingId: r.meeting_id, text: r.text, owner: r.owner, status: r.status })),
    documents: documents.rows.map((r) => ({ id: r.id, filename: r.filename, uploadedAt: new Date(r.uploaded_at).toISOString(), passages: r.passages })),
    mentions: [
      ...meetingMentions.rows.map((r) => ({ from: { kind: 'meeting' as const, id: r.meeting_id }, type: r.type, value: r.canonical_value })),
      ...documentMentions.rows.map((r) => ({ from: { kind: 'document' as const, id: r.document_id }, type: r.type, value: r.canonical_value })),
    ],
    conflicts: conflicts.rows.flatMap((r) => {
      if (r.against_source === 'DOCUMENT' && r.against_document) {
        return [{ meetingId: r.meeting_id, decision: r.decision, relation: r.relation, reason: r.reason, against: { kind: 'document' as const, documentId: r.against_document, locator: r.against_locator, text: r.against_text } }];
      }
      if (r.against_source === 'DECISION' && r.against_meeting) {
        return [{ meetingId: r.meeting_id, decision: r.decision, relation: r.relation, reason: r.reason, against: { kind: 'decision' as const, meetingId: r.against_meeting, text: r.against_decision } }];
      }
      return [];
    }),
  };
}
```

A `DECISION` knowledge doc keeps the decision text in `resolution` (see `writeDecisionDocs` in `apps/api/src/db/memory.ts`). That is why `against_decision` reads `k.resolution`.

```ts
// apps/api/src/routes/graph.ts
import type { Express, Request } from 'express';
import type { Pool } from 'pg';
import { readGraphRows } from '../db/graph.js';
import { buildGraph } from '../graph/build.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function mountGraphRoutes(app: Express, d: { pool: Pool; orgOf: (req: Request) => string | null }): void {
  app.get('/api/graph', (req, res) => {
    const orgId = d.orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
    if (!UUID.test(orgId)) {
      res.status(400).json({ error: 'invalid_org' });
      return;
    }
    const requested = Number(req.query.days ?? 90);
    const days = Number.isFinite(requested) ? Math.min(365, Math.max(1, Math.round(requested))) : 90;
    const focus = typeof req.query.focus === 'string' && req.query.focus !== '' ? req.query.focus : undefined;
    void readGraphRows(d.pool, orgId, days)
      .then((rows) => res.json(buildGraph(rows, focus ? { focus } : {})))
      .catch((err) => {
        console.error(JSON.stringify({ msg: 'graph failed' }), err);
        res.status(500).json({ error: 'graph_failed' });
      });
  });
}
```

Mount it in `server.ts` next to `mountDocumentRoutes`: `mountGraphRoutes(app, { pool, orgOf });`.

```ts
// apps/api/test/graph-endpoint.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { saveOutcomes } from '../src/db/notes.js';
import { createServer } from '../src/server.js';
import { ingestDocument } from '../src/documents/ingest.js';

let pool: Pool;
let orgId: string;
const embedder = { embed: async () => new Float32Array(384).fill(0.01) };

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `graph-endpoint-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = $1', [orgId]);
  await pool.end();
});

describe('GET /api/graph', () => {
  it('draws the team’s meetings, decisions, owners and documents', async () => {
    const meetingId = await createMeeting(pool, { orgId, title: 'Retention planning', severity: 'SEV-3', type: 'planning' });
    await saveOutcomes(pool, {
      orgId,
      meetingId,
      decisions: [{ text: 'Keep logs for 90 days', segmentIds: [] }],
      actionItems: [{ text: 'Write the retention job', owner: 'Priya', segmentIds: [] }],
    } as never);
    await ingestDocument({ pool, embedder }, {
      orgId,
      filename: 'data-policy.md',
      bytes: new TextEncoder().encode(`# Policy\n\n## Retention\nLogs are retained for ninety days and then deleted permanently. ${randomUUID()}`),
    });

    const res = await request(createServer({ pool })).get(`/api/graph?orgId=${orgId}`);
    expect(res.status).toBe(200);
    const types = new Set(res.body.nodes.map((n: { type: string }) => n.type));
    expect([...types].sort()).toEqual(['action', 'decision', 'document', 'meeting', 'person']);
    expect(res.body.edges.some((e: { type: string }) => e.type === 'owns')).toBe(true);
    expect(res.body.truncated).toBe(false);
  });

  it('needs an org', async () => {
    expect((await request(createServer({ pool })).get('/api/graph')).status).toBe(400);
  });
});
```

Read `apps/api/src/db/notes.ts` for the exact `saveOutcomes` signature, and build its argument to match. The `as never` is there only so this plan compiles if the field names differ; drop it once the argument matches.

Run: `pnpm exec vitest run apps/api/test/graph apps/api/test/graph-endpoint.test.ts && pnpm --filter @clausetrace/api typecheck`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src apps/api/test
git commit -m "feat(api): the team's memory as a graph, every edge with its evidence

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Web: documents panel, document citations, and conflicts with documents

**Files:**
- Modify: `apps/web/src/api.ts` (add document calls; `source` gains `'DOCUMENT'`)
- Create: `apps/web/src/components/DocumentsPanel.tsx`
- Modify:
  - `apps/web/src/Landing.tsx` (show `DocumentsPanel` and a "Graph" link when `orgId !== null`);
  - `apps/web/src/panels/MatchesPanel.tsx` (`provenanceOf('DOCUMENT')`, and `ours` includes `DOCUMENT`);
  - `apps/web/src/panels/Contradictions.tsx` (document wording and excerpt).
- Test:
  - `apps/web/test/DocumentsPanel.test.tsx`;
  - additions to `apps/web/test/Contradictions.test.tsx`, `apps/web/test/MatchesPanel.test.tsx` and `apps/web/test/Landing.test.tsx`.

**Interfaces:**
- Consumes: the HTTP routes from Task 4, and `previous.kind`, `locator` and `excerpt` from Task 5.
- Produces, in `api.ts`:
  - `interface DocumentItem { id: string; filename: string; mime: string; bytes: number; pages: number | null; passages: number; uploadedAt: string }`
  - `fetchDocuments(apiUrl: string, orgId: string): Promise<DocumentItem[]>`
  - `uploadDocument(apiUrl: string, orgId: string, file: File): Promise<{ document: DocumentItem; created: boolean }>`. A non-2xx reply throws an `Error` whose message is the server's `message`, or `upload failed: <status>`.
  - `deleteDocument(apiUrl: string, orgId: string, id: string): Promise<void>`
- Produces: `DocumentsPanel({ apiUrl, orgId }: { apiUrl: string; orgId: string })`.

- [ ] **Step 1: Write the failing panel test**

```tsx
// apps/web/test/DocumentsPanel.test.tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DocumentsPanel } from '../src/components/DocumentsPanel.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';
const doc = { id: 'd1', filename: 'data-policy.md', mime: 'text/markdown', bytes: 2048, pages: null, passages: 3, uploadedAt: '2026-11-14T10:00:00Z' };

function mockFetch(handler: (url: string, init?: RequestInit) => Response) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => handler(url, init));
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => vi.unstubAllGlobals());

describe('DocumentsPanel', () => {
  it('lists the team’s documents', async () => {
    mockFetch(() => new Response(JSON.stringify([doc]), { status: 200 }));
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByText('data-policy.md')).toBeInTheDocument();
    expect(screen.getByText(/3 passages/)).toBeInTheDocument();
  });

  it('uploads a chosen file as the request body and shows it', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    mockFetch((url, init) => {
      calls.push({ url, init });
      if (init?.method === 'POST') return new Response(JSON.stringify({ document: doc }), { status: 201 });
      return new Response('[]', { status: 200 });
    });
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    const file = new File(['# Policy'], 'data-policy.md', { type: 'text/markdown' });
    await userEvent.upload(screen.getByLabelText(/upload a document/i), file);
    expect(await screen.findByText('data-policy.md')).toBeInTheDocument();
    const post = calls.find((c) => c.init?.method === 'POST')!;
    expect(post.url).toBe(`http://api/api/documents?name=data-policy.md&orgId=${ORG}`);
    expect(post.init?.body).toBe(file);
  });

  it('says why a file was refused', async () => {
    mockFetch((_url, init) =>
      init?.method === 'POST'
        ? new Response(JSON.stringify({ error: 'no_text', message: 'No text found. Is it a scanned PDF?' }), { status: 422 })
        : new Response('[]', { status: 200 }),
    );
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.upload(screen.getByLabelText(/upload a document/i), new File(['x'], 'scan.pdf'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No text found. Is it a scanned PDF?');
  });

  it('forgets a document when asked', async () => {
    let listed = [doc];
    mockFetch((_url, init) => {
      if (init?.method === 'DELETE') {
        listed = [];
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify(listed), { status: 200 });
    });
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.click(await screen.findByRole('button', { name: /remove data-policy.md/i }));
    await waitFor(() => expect(screen.queryByText('data-policy.md')).not.toBeInTheDocument());
  });
});
```

If `apiFetch` in `apps/web/src/auth.ts` adds headers by building a new `init`, `post.init?.body` is still the file. If the test's fetch mock receives a `Request` object instead, adapt the assertion to read `.body` from it, keeping its meaning: the body is the file.

- [ ] **Step 2: Run it to see it fail**

Run (PowerShell): `Set-Location 'E:\clausetrace-ai\.worktrees\v2-docs-graph'; pnpm exec vitest run apps/web/test/DocumentsPanel.test.tsx`
Expected: FAIL, the module is not found.

- [ ] **Step 3: Implement the api calls and the panel**

Append to `apps/web/src/api.ts`, and change the `source` union at line 64 to include `'DOCUMENT'`:

```ts
export interface DocumentItem {
  id: string;
  filename: string;
  mime: string;
  bytes: number;
  pages: number | null;
  passages: number;
  uploadedAt: string;
}

export async function fetchDocuments(apiUrl: string, orgId: string): Promise<DocumentItem[]> {
  const res = await apiFetch(`${apiUrl}/api/documents?orgId=${orgId}`);
  await expectOk(res, 'fetch documents');
  return (await res.json()) as DocumentItem[];
}

/** The file is sent as the body, unchanged; the server says why when it refuses one. */
export async function uploadDocument(
  apiUrl: string,
  orgId: string,
  file: File,
): Promise<{ document: DocumentItem; created: boolean }> {
  const res = await apiFetch(`${apiUrl}/api/documents?name=${encodeURIComponent(file.name)}&orgId=${orgId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `upload failed: ${res.status}`);
  }
  const { document } = (await res.json()) as { document: DocumentItem };
  return { document, created: res.status === 201 };
}

export async function deleteDocument(apiUrl: string, orgId: string, id: string): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/documents/${id}?orgId=${orgId}`, { method: 'DELETE' });
  await expectOk(res, 'delete document');
}
```

```tsx
// apps/web/src/components/DocumentsPanel.tsx
import { useEffect, useState, type ChangeEvent, type JSX } from 'react';
import { deleteDocument, fetchDocuments, uploadDocument, type DocumentItem } from '../api.js';

const size = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * What the team has written down, beside what it has said. Every passage becomes
 * memory: questions, suggestions and conflict warnings can cite it.
 */
export function DocumentsPanel({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const [docs, setDocs] = useState<DocumentItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchDocuments(apiUrl, orgId)
      .then((list) => {
        if (!cancelled) setDocs(list);
      })
      .catch(() => {
        if (!cancelled) setDocs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  async function onChoose(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const { document } = await uploadDocument(apiUrl, orgId, file);
      setDocs((list) => [document, ...(list ?? []).filter((d) => d.id !== document.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }

  async function onRemove(id: string): Promise<void> {
    await deleteDocument(apiUrl, orgId, id);
    setDocs((list) => (list ?? []).filter((d) => d.id !== id));
  }

  return (
    <section aria-label="Documents" className="flex flex-col gap-3">
      <h2 className="font-mono text-[11px] font-semibold uppercase tracking-badge text-fg-faint">
        Documents{docs !== null ? ` · ${docs.length}` : ''}
      </h2>
      <label className="flex cursor-pointer flex-col gap-1 rounded border border-dashed border-edge-strong bg-ink-panel px-4 py-4 text-[14px] text-fg-body hover:border-signal-info">
        <span>{busy ? 'Reading…' : 'Upload a document: PDF, Word, Markdown or text, up to 10 MB'}</span>
        <span className="text-[12px] text-fg-faint">ClauseTrace will cite it in answers and warn when a meeting contradicts it.</span>
        <input
          type="file"
          aria-label="Upload a document"
          accept=".pdf,.docx,.md,.markdown,.txt"
          className="sr-only"
          disabled={busy}
          onChange={(e) => void onChoose(e)}
        />
      </label>
      {error !== null && (
        <p role="alert" className="text-[13px] text-signal-bad">
          {error}
        </p>
      )}
      {docs?.map((d) => (
        <div key={d.id} className="flex items-center gap-3 rounded border border-edge bg-ink-panel px-4 py-2.5">
          <span className="text-[15px] text-fg-bright">{d.filename}</span>
          <span className="font-mono text-[11px] text-fg-faint">
            {d.passages} passages · {d.pages !== null ? `${d.pages} pages · ` : ''}
            {size(d.bytes)}
          </span>
          <button
            type="button"
            aria-label={`Remove ${d.filename}`}
            className="ml-auto text-[12px] text-fg-mid hover:text-signal-bad"
            onClick={() => void onRemove(d.id)}
          >
            Remove
          </button>
        </div>
      ))}
    </section>
  );
}
```

In `Landing.tsx`, inside the `orgId !== null` area, below `JoinCall`, render:
```tsx
<DocumentsPanel apiUrl={apiUrl} orgId={orgId} />
<a href="/?graph=1" className="text-[14px] text-signal-info hover:underline">Explore your team’s memory as a graph →</a>
```

- [ ] **Step 4: Document matches and conflict cards**

In `MatchesPanel.tsx`:
- `provenanceOf`: add `if (source === 'DOCUMENT') return { label: 'Doc', caption: 'from your team’s documents' };` before the public fallback.
- Both `const ours = …` lines: add `|| match.source === 'DOCUMENT'`.
- Where the card labels its body `'Decided'` or `'Resolution'`, use `match.source === 'DOCUMENT' ? 'Says' : …`, and show `match.context` for documents. Read the component first, and render a document's passage text where it now renders the resolution.

In `Contradictions.tsx`, change the heading and the "Earlier" line:

```tsx
          <span className="font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-bright">
            ⚠ {c.relation === 'contradicts' ? 'Contradicts' : 'Updates'}{' '}
            {c.previous.kind === 'document' ? `your document ${c.previous.title}` : `a decision from ${c.previous.date}`}
          </span>
          <p className="text-[14px] text-fg-bright">{c.decision}</p>
          {c.previous.kind === 'document' ? (
            <blockquote className="border-l-2 border-edge-strong pl-2 text-[12px] text-fg-mid">
              “{c.previous.excerpt}”
            </blockquote>
          ) : (
            <p className="text-[12px] text-fg-mid">
              Earlier: <span>{c.previous.title}</span>
            </p>
          )}
```

Add tests:
- `Contradictions.test.tsx`: push an event with `previous: { docId: 'p1', title: 'data-policy.md · Retention', date: '2026-11-01', meetingId: null, kind: 'document', locator: 'Retention', excerpt: 'Logs are retained for 90 days.' }`, then expect the text `Contradicts your document data-policy.md · Retention` and the quoted excerpt. Copy how the existing test seeds the store. Existing tests whose events lack `kind` must still pass, so check `kind !== 'document'`, not `kind === 'decision'`.
- `MatchesPanel.test.tsx`: a `DOCUMENT` match renders the label `Doc`.
- `Landing.test.tsx`: with an org, the "Upload a document" input and the graph link are present. Stub `fetch` so both list calls return `[]`.

- [ ] **Step 5: Run the web tests and typecheck**

Run (PowerShell): `Set-Location 'E:\clausetrace-ai\.worktrees\v2-docs-graph'; pnpm exec vitest run apps/web; pnpm --filter @clausetrace/web typecheck`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add apps/web
git commit -m "feat(web): upload documents, see them cited, and see when a meeting contradicts one

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Web: the graph view

**Files:**
- Modify: `apps/web/package.json` (add `d3-force@3.0.0`, and the dev dependency `@types/d3-force@3.0.10`)
- Create: `apps/web/src/graph/layout.ts`, `apps/web/src/graph/NodePanel.tsx`, `apps/web/src/graph/GraphView.tsx`
- Modify: `apps/web/src/api.ts` (`fetchGraph` and the graph types); `apps/web/src/App.tsx` (render `GraphView` when the URL has `?graph=1`)
- Test: `apps/web/test/graphLayout.test.ts`, `apps/web/test/GraphView.test.tsx`

**Interfaces:**
- Consumes: `GET /api/graph` (Task 6). Its types are mirrored in `api.ts`:
  - `GraphNode`, `GraphEdge` and `Graph`, the same shapes as `apps/api/src/graph/build.ts`;
  - `fetchGraph(apiUrl: string, orgId: string, opts?: { days?: number; focus?: string }): Promise<Graph>`.
- Produces:
  - `layoutGraph(graph: Graph, size: { width: number; height: number }, ticks?: number): Map<string, { x: number; y: number }>`: deterministic, every position inside the box.
  - `NODE_COLOURS: Record<NodeType, string>`
  - `GraphView({ apiUrl, orgId })`
  - `NodePanel({ node, edges, nodes, onClose })`

- [ ] **Step 1: Add the dependency**

Run: `pnpm --filter @clausetrace/web add d3-force@3.0.0 && pnpm --filter @clausetrace/web add -D @types/d3-force@3.0.10`

- [ ] **Step 2: Write the failing tests**

```ts
// apps/web/test/graphLayout.test.ts
import { describe, it, expect } from 'vitest';
import { layoutGraph } from '../src/graph/layout.js';
import type { Graph } from '../src/api.js';

const graph: Graph = {
  nodes: [
    { id: 'meeting:m1', type: 'meeting', label: 'Planning', evidence: [] },
    { id: 'decision:d1', type: 'decision', label: 'Keep logs 90 days', evidence: [] },
    { id: 'person:priya', type: 'person', label: 'Priya', evidence: [] },
  ],
  edges: [
    { source: 'decision:d1', target: 'meeting:m1', type: 'decided_in' },
    { source: 'person:priya', target: 'meeting:m1', type: 'spoke_in' },
  ],
  truncated: false,
};

describe('layoutGraph', () => {
  it('places every node inside the box', () => {
    const pos = layoutGraph(graph, { width: 800, height: 600 });
    expect(pos.size).toBe(3);
    for (const p of pos.values()) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(800);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(600);
    }
  });

  it('is the same every time for the same graph', () => {
    const a = layoutGraph(graph, { width: 800, height: 600 });
    const b = layoutGraph(graph, { width: 800, height: 600 });
    expect([...a.entries()]).toEqual([...b.entries()]);
  });
});
```

```tsx
// apps/web/test/GraphView.test.tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraphView } from '../src/graph/GraphView.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';
const graph = {
  nodes: [
    { id: 'meeting:m1', type: 'meeting', label: 'Retention planning', meetingId: 'm1', evidence: [{ label: 'Summary', text: 'Agreed log retention.' }] },
    { id: 'decision:d1', type: 'decision', label: 'Keep logs for 90 days', meetingId: 'm1', evidence: [{ label: 'Priya', text: "Let's keep them 90 days." }] },
    { id: 'document:doc1', type: 'document', label: 'data-policy.md', documentId: 'doc1', evidence: [{ label: 'Retention', text: 'Logs are retained for 90 days.' }] },
  ],
  edges: [
    { source: 'decision:d1', target: 'meeting:m1', type: 'decided_in' },
    { source: 'decision:d1', target: 'document:doc1', type: 'updates', reason: 'Same period, restated.' },
  ],
  truncated: false,
};

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(graph), { status: 200 })));
});

describe('GraphView', () => {
  it('draws a node for everything in the team’s memory', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByRole('button', { name: /decision: keep logs for 90 days/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /document: data-policy.md/i })).toBeInTheDocument();
  });

  it('opens a node’s evidence and its links when clicked', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    await userEvent.click(await screen.findByRole('button', { name: /decision: keep logs for 90 days/i }));
    const panel = screen.getByRole('complementary', { name: /keep logs for 90 days/i });
    expect(panel).toHaveTextContent("Let's keep them 90 days.");
    expect(panel).toHaveTextContent('Updates data-policy.md');
    expect(panel).toHaveTextContent('Same period, restated.');
    expect(screen.getByRole('link', { name: /open the meeting/i })).toHaveAttribute('href', '/?meeting=m1');
  });

  it('hides a type when its toggle is turned off', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    await screen.findByRole('button', { name: /document: data-policy.md/i });
    await userEvent.click(screen.getByRole('checkbox', { name: /documents/i }));
    expect(screen.queryByRole('button', { name: /document: data-policy.md/i })).not.toBeInTheDocument();
  });

  it('finds a node by search', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    await screen.findByRole('button', { name: /decision: keep logs/i });
    await userEvent.type(screen.getByRole('searchbox', { name: /search the graph/i }), 'policy');
    expect(screen.getByRole('button', { name: /document: data-policy.md/i })).toHaveAttribute('data-match', 'true');
    expect(screen.getByRole('button', { name: /decision: keep logs/i })).toHaveAttribute('data-match', 'false');
  });
});
```

- [ ] **Step 3: Run them to see them fail**

Run (PowerShell): `Set-Location 'E:\clausetrace-ai\.worktrees\v2-docs-graph'; pnpm exec vitest run apps/web/test/graphLayout.test.ts apps/web/test/GraphView.test.tsx`
Expected: FAIL, the modules are not found.

- [ ] **Step 4: Implement**

Append to `apps/web/src/api.ts`:

```ts
export type NodeType = 'person' | 'meeting' | 'decision' | 'action' | 'document' | 'topic';
export type EdgeType = 'spoke_in' | 'decided_in' | 'owns' | 'action_of' | 'mentions' | 'contradicts' | 'updates';
export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  date?: string;
  meetingId?: string;
  documentId?: string;
  evidence: Array<{ label: string; text: string }>;
}
export interface GraphEdge { source: string; target: string; type: EdgeType; reason?: string }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[]; truncated: boolean }

export async function fetchGraph(
  apiUrl: string,
  orgId: string,
  opts: { days?: number; focus?: string } = {},
): Promise<Graph> {
  const q = new URLSearchParams({ orgId, days: String(opts.days ?? 90) });
  if (opts.focus) q.set('focus', opts.focus);
  const res = await apiFetch(`${apiUrl}/api/graph?${q.toString()}`);
  await expectOk(res, 'fetch graph');
  return (await res.json()) as Graph;
}
```

```ts
// apps/web/src/graph/layout.ts
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, type SimulationNodeDatum } from 'd3-force';
import type { Graph, NodeType } from '../api.js';

export const NODE_COLOURS: Record<NodeType, string> = {
  person: '#60a5fa',
  meeting: '#a78bfa',
  decision: '#34d399',
  action: '#fbbf24',
  document: '#f472b6',
  topic: '#94a3b8',
};

type SimNode = SimulationNodeDatum & { id: string };

/** Seeded by the node's position in the list, so the same graph always lands the same way. */
export function layoutGraph(
  graph: Graph,
  size: { width: number; height: number },
  ticks = 300,
): Map<string, { x: number; y: number }> {
  const n = Math.max(1, graph.nodes.length);
  const nodes: SimNode[] = graph.nodes.map((node, i) => ({
    id: node.id,
    x: size.width / 2 + Math.cos((2 * Math.PI * i) / n) * size.width * 0.3,
    y: size.height / 2 + Math.sin((2 * Math.PI * i) / n) * size.height * 0.3,
  }));
  const ids = new Set(nodes.map((x) => x.id));
  const links = graph.edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => ({ source: e.source, target: e.target }));

  const sim = forceSimulation(nodes)
    .force('link', forceLink<SimNode, { source: string; target: string }>(links).id((d) => d.id).distance(70))
    .force('charge', forceManyBody().strength(-160))
    .force('center', forceCenter(size.width / 2, size.height / 2))
    .force('collide', forceCollide(18))
    .stop();
  for (let i = 0; i < ticks; i++) sim.tick();

  const pad = 24;
  const clamp = (v: number, max: number) => Math.min(max - pad, Math.max(pad, v));
  return new Map(nodes.map((d) => [d.id, { x: clamp(d.x ?? 0, size.width), y: clamp(d.y ?? 0, size.height) }]));
}
```

`d3-force` uses no randomness when every node starts with a position. `forceManyBody` jitters exactly coincident nodes using a seeded LCG in v3, so the result is deterministic.

```tsx
// apps/web/src/graph/NodePanel.tsx
import type { JSX } from 'react';
import type { GraphEdge, GraphNode } from '../api.js';

const VERB: Record<GraphEdge['type'], string> = {
  spoke_in: 'Spoke in',
  decided_in: 'Decided in',
  owns: 'Owns',
  action_of: 'From',
  mentions: 'Mentions',
  contradicts: 'Contradicts',
  updates: 'Updates',
};

/** Everything a node stands on: what was said, and what it is connected to and why. */
export function NodePanel({
  node,
  edges,
  nodes,
  onClose,
}: {
  node: GraphNode;
  edges: GraphEdge[];
  nodes: Map<string, GraphNode>;
  onClose: () => void;
}): JSX.Element {
  const out = edges.filter((e) => e.source === node.id);
  const into = edges.filter((e) => e.target === node.id);
  return (
    <aside aria-label={node.label} className="flex w-80 shrink-0 flex-col gap-3 overflow-y-auto border-l border-edge bg-ink-panel p-4">
      <div className="flex items-start gap-2">
        <span className="font-mono text-[10px] uppercase text-fg-faint">{node.type}</span>
        <button type="button" onClick={onClose} className="ml-auto text-[12px] text-fg-mid" aria-label="Close">
          ✕
        </button>
      </div>
      <h3 className="text-[16px] font-semibold text-fg-bright">{node.label}</h3>
      {node.meetingId && (
        <a href={`/?meeting=${node.meetingId}`} className="text-[13px] text-signal-info hover:underline">
          Open the meeting →
        </a>
      )}
      {node.evidence.length > 0 && (
        <section className="flex flex-col gap-2">
          {node.evidence.map((e, i) => (
            <blockquote key={i} className="border-l-2 border-edge-strong pl-2 text-[13px] text-fg-body">
              <span className="font-mono text-[10px] uppercase text-fg-faint">{e.label}</span>
              <br />“{e.text}”
            </blockquote>
          ))}
        </section>
      )}
      <ul className="flex flex-col gap-1.5 text-[13px] text-fg-mid">
        {out.map((e) => (
          <li key={`o-${e.target}-${e.type}`}>
            {VERB[e.type]} {nodes.get(e.target)?.label ?? e.target}
            {e.reason && <span className="block text-[12px] text-fg-faint">{e.reason}</span>}
          </li>
        ))}
        {into.map((e) => (
          <li key={`i-${e.source}-${e.type}`}>
            {nodes.get(e.source)?.label ?? e.source} · {VERB[e.type].toLowerCase()} this
            {e.reason && <span className="block text-[12px] text-fg-faint">{e.reason}</span>}
          </li>
        ))}
      </ul>
    </aside>
  );
}
```

```tsx
// apps/web/src/graph/GraphView.tsx
import { useEffect, useMemo, useState, type JSX } from 'react';
import { fetchGraph, type Graph, type NodeType } from '../api.js';
import { layoutGraph, NODE_COLOURS } from './layout.js';
import { NodePanel } from './NodePanel.js';

const WIDTH = 960;
const HEIGHT = 640;
const TYPES: Array<{ type: NodeType; label: string }> = [
  { type: 'meeting', label: 'Meetings' },
  { type: 'decision', label: 'Decisions' },
  { type: 'action', label: 'Action items' },
  { type: 'person', label: 'People' },
  { type: 'document', label: 'Documents' },
  { type: 'topic', label: 'Topics' },
];
const CONFLICT = new Set(['contradicts', 'updates']);

/** The team's memory as one picture: who decided what, where, and what it conflicts with. */
export function GraphView({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState<Set<NodeType>>(new Set());
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchGraph(apiUrl, orgId)
      .then((g) => {
        if (!cancelled) setGraph(g);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  const visible = useMemo<Graph | null>(() => {
    if (graph === null) return null;
    const nodes = graph.nodes.filter((n) => !hidden.has(n.type));
    const ids = new Set(nodes.map((n) => n.id));
    return { ...graph, nodes, edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
  }, [graph, hidden]);
  const positions = useMemo(() => (visible ? layoutGraph(visible, { width: WIDTH, height: HEIGHT }) : new Map()), [visible]);
  const byId = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph]);
  const q = query.trim().toLowerCase();

  if (failed) return <p className="p-6 text-fg-mid">The graph could not be loaded.</p>;
  if (visible === null) return <p className="p-6 text-fg-faint">Drawing your team’s memory…</p>;

  const node = selected ? byId.get(selected) : undefined;
  return (
    <main className="flex min-h-screen flex-col bg-ink text-fg">
      <header className="flex flex-wrap items-center gap-4 border-b border-edge px-6 py-3">
        <a href="/" className="font-mono text-[11px] font-semibold uppercase tracking-badge text-fg-faint">
          ← ClauseTrace
        </a>
        <h1 className="text-[16px] font-semibold text-fg-bright">Team memory</h1>
        <input
          type="search"
          aria-label="Search the graph"
          placeholder="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="rounded border border-edge bg-ink-sunken px-2 py-1 text-[13px]"
        />
        {TYPES.map((t) => (
          <label key={t.type} className="flex items-center gap-1.5 text-[12px] text-fg-mid">
            <input
              type="checkbox"
              checked={!hidden.has(t.type)}
              onChange={() =>
                setHidden((h) => {
                  const next = new Set(h);
                  if (next.has(t.type)) next.delete(t.type);
                  else next.add(t.type);
                  return next;
                })
              }
            />
            <span aria-hidden="true" style={{ color: NODE_COLOURS[t.type] }}>●</span>
            {t.label}
          </label>
        ))}
        {graph?.truncated && <span className="text-[12px] text-signal-warn">Showing the most recent 300 items.</span>}
      </header>
      <div className="flex flex-1">
        {visible.nodes.length === 0 ? (
          <p className="p-6 text-fg-faint">Nothing yet. Hold a meeting or upload a document, and it appears here.</p>
        ) : (
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-[calc(100vh-56px)] flex-1" role="img" aria-label="Knowledge graph">
            {visible.edges.map((e) => {
              const a = positions.get(e.source);
              const b = positions.get(e.target);
              if (!a || !b) return null;
              return (
                <line
                  key={`${e.source}-${e.target}-${e.type}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={e.type === 'contradicts' ? '#f87171' : e.type === 'updates' ? '#fbbf24' : '#334155'}
                  strokeWidth={CONFLICT.has(e.type) ? 2.5 : 1}
                  strokeDasharray={e.type === 'mentions' ? '3 3' : undefined}
                />
              );
            })}
            {visible.nodes.map((n) => {
              const p = positions.get(n.id);
              if (!p) return null;
              const match = q === '' || n.label.toLowerCase().includes(q);
              return (
                <g
                  key={n.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${n.type}: ${n.label}`}
                  data-match={String(q !== '' && match)}
                  opacity={match ? 1 : 0.25}
                  transform={`translate(${p.x},${p.y})`}
                  onClick={() => setSelected(n.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelected(n.id);
                  }}
                  className="cursor-pointer"
                >
                  <circle r={n.type === 'meeting' || n.type === 'document' ? 9 : 6} fill={NODE_COLOURS[n.type]} stroke={selected === n.id ? '#fff' : 'none'} strokeWidth={2} />
                  <text x={11} y={4} fontSize={10} fill="#cbd5e1">
                    {n.label.length > 32 ? `${n.label.slice(0, 31)}…` : n.label}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
        {node && <NodePanel node={node} edges={graph?.edges ?? []} nodes={byId} onClose={() => setSelected(null)} />}
      </div>
    </main>
  );
}
```

The search test expects `data-match="false"` for a non-matching node while a query is typed, and `"true"` for a matching one. With no query, `data-match` is `"false"` everywhere and every node is drawn at full opacity. That is the expression above.

In `apps/web/src/App.tsx`, before the `Landing` return at line 46, add:
```tsx
if (new URLSearchParams(window.location.search).get('graph') === '1' && orgId !== null) {
  return <GraphView apiUrl={API_URL} orgId={orgId} />;
}
```
with `import { GraphView } from './graph/GraphView.js';`.

- [ ] **Step 5: Run the web tests, typecheck and build**

Run (PowerShell): `Set-Location 'E:\clausetrace-ai\.worktrees\v2-docs-graph'; pnpm exec vitest run apps/web; pnpm --filter @clausetrace/web typecheck; pnpm --filter @clausetrace/web build`
Expected: all pass; the build succeeds.

- [ ] **Step 6: Commit**

```bash
git add apps/web pnpm-lock.yaml
git commit -m "feat(web): explore the team's memory as a graph, with the evidence behind every node

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: End-to-end check, a sample document, and the docs

**Files:**
- Create: `fixtures/docs/data-policy.md`, a realistic 400–600-word team data policy with sections Retention, Access, Backups and Incidents. Retention says application logs are kept 90 days.
- Modify: `e2e/skeleton.spec.ts` (one new test)
- Modify: `docs/platforms.md` or `README.md`: a short "Documents and the graph" section.
- Modify: `docs/superpowers/specs/2026-11-14-v2-step12-documents-and-graph-design.md`. Record two changes:
  1. Passages are stored one `knowledge_docs` row each.
  2. The brief is unchanged: documents reach it only through Q&A and suggestions.

**Interfaces:**
- Consumes: everything above. The api must run with an embedder loaded (local MiniLM in `models/`), as the existing e2e setup does.

- [ ] **Step 1: Write the sample document**

Write `fixtures/docs/data-policy.md` with a `# Data policy` title and the four `##` sections. The Retention section must contain this sentence verbatim: "Application logs are retained for 90 days and then permanently deleted." The other sections are plausible policy text, each 80–150 words.

- [ ] **Step 2: Add the e2e test**

Add to `e2e/skeleton.spec.ts`, outside the serial describe:

```ts
test.describe('documents', () => {
  test('an uploaded policy is cited when the team asks about it', async ({ page }) => {
    const { readFileSync } = await import('node:fs');
    const orgId = execFileSync(process.execPath, ['scripts/seed-demo-meeting.mjs', '--org-only'], { encoding: 'utf8', cwd: ROOT })
      .trim()
      .split('\n')
      .pop()!
      .trim();
    const body = readFileSync(resolve(ROOT, 'fixtures/docs/data-policy.md'));
    const up = await fetch(`${API_URL}/api/documents?name=data-policy.md&orgId=${orgId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body,
    });
    expect([200, 201]).toContain(up.status);

    const ask = await fetch(`${API_URL}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId, question: 'How long do we keep application logs?' }),
    });
    const answer = (await ask.json()) as { citations: Array<{ title: string; source: string }> };
    expect(answer.citations.some((c) => c.source === 'DOCUMENT' && c.title.startsWith('data-policy.md'))).toBe(true);

    await page.goto(`/?graph=1`);
    await expect(page.getByRole('img', { name: 'Knowledge graph' })).toBeVisible();
  });
});
```

Read `scripts/seed-demo-meeting.mjs` first. If it has no `--org-only` flag, get an org id the way it does: either add a flag that prints only the org id (`createOrg` and nothing else), or call it as is and read the org from `GET /api/meetings/<id>`. Do whichever needs the smaller change.

The graph page needs an org id. In development (open auth), `App.tsx` gets `orgId` from the token or a query parameter; read `App.tsx` to see which. If it is a query parameter, go to `/?graph=1&orgId=${orgId}`.

- [ ] **Step 3: Run the whole suite and the e2e suite**

```powershell
Set-Location 'E:\clausetrace-ai\.worktrees\v2-docs-graph'
pnpm -r build
pnpm test
pnpm fixtures
```

Then start the api (`node --env-file=.env apps/api/dist/index.js`) and web (`pnpm --filter @clausetrace/web dev --port 5173`) in the background. Run `Set-Location e2e; npx playwright test`.
Expected: every unit test and every e2e test passes, 8 e2e in all. Stop both servers afterwards, by process id, before removing anything.

- [ ] **Step 4: Write the docs**

Add a short section to `README.md`, or wherever the feature list lives, under the heading "Documents and the team graph". Cover:
- what can be uploaded, and the limits;
- that nothing is sent to a model at upload;
- how citations look;
- the conflict warning;
- where the graph is (`/?graph=1`, linked from the front page).

Update the spec as listed under Files.

- [ ] **Step 5: Commit**

```bash
git add fixtures/docs e2e README.md docs
git commit -m "test(e2e): an uploaded policy is cited in answers; docs for documents and the graph

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review notes

**Spec coverage:**

| Spec section | Task |
|---|---|
| §1 upload: formats, limits, refusals, splitting, storage, re-upload, delete, list | 1–4 |
| §2 retrieval (Q&A, suggestions) and citations | 3, 7 |
| §2 live conflicts with documents | 5, 7 |
| §2 persistence | 5 |
| §3 graph API, nodes, edges, rules, evidence | 6 |
| §3 graph web | 8 |
| §4 testing | in every task |
| §4 e2e | 9 |

The brief was dropped from §2 on purpose. It reads decisions only, and adding documents to it would mislabel them. Task 9 records that in the spec.

- **Type consistency:**
  - `DocumentRow` (api) matches `DocumentItem` (web).
  - `GraphNode`, `GraphEdge` and `Graph` are mirrored exactly in `api.ts`.
  - `previous.kind`, `locator` and `excerpt` are defined in Task 5 and used in Task 7.
  - `DocumentIngest` is defined in Task 4 and used in `server.ts` and `index.ts`.
- **Known judgement calls, flagged in place:**
  - which `mammoth` import form compiles;
  - whether `signals.semantic` is a cosine (Task 5, Step 4);
  - the exact `saveOutcomes` signature (Task 6);
  - how the e2e test gets an org id (Task 9).
