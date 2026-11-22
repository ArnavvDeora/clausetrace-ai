import { Worker } from 'node:worker_threads';
import type { Block } from './split.js';

/**
 * pdf.js and mammoth are synchronous, CPU-heavy JavaScript. On the api's own thread a
 * large file froze every live meeting's transcript and socket for as long as it took,
 * so they run in a worker thread. The file lives outside src/ and is plain JavaScript:
 * two levels up from both src/documents and dist/documents, so one path serves Vitest
 * and production alike.
 */
const EXTRACT_WORKER = new URL('../../workers/extract-text.mjs', import.meta.url);

/** A file that takes longer than this to read is refused, rather than holding a thread. */
export const EXTRACT_TIMEOUT_MS = 30_000;

type Extracted = { ok: true; pages: string[]; totalPages: number } | { ok: true; html: string };

/** Runs the extraction in a fresh worker. Exported for tests (the timeout). */
export function extractInWorker(
  format: 'pdf' | 'docx',
  bytes: Uint8Array,
  timeoutMs = EXTRACT_TIMEOUT_MS,
): Promise<Extracted> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(EXTRACT_WORKER, { workerData: { format, bytes } });
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`reading the file took longer than ${timeoutMs} ms`))),
      timeoutMs,
    );
    worker.once('message', (msg: Extracted | { ok: false; message: string }) =>
      finish(() => (msg.ok ? resolve(msg) : reject(new Error(msg.message)))),
    );
    worker.once('error', (err) => finish(() => reject(err)));
    worker.once('exit', (code) =>
      finish(() => reject(new Error(`the reader stopped unexpectedly (exit ${code})`))),
    );
  });
}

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
  const extracted = await extractInWorker('docx', bytes);
  const html = 'html' in extracted ? extracted.html : '';
  const blocks: Block[] = [];
  for (const m of html.matchAll(/<(h[1-6]|p|li)[^>]*>([\s\S]*?)<\/\1>/g)) {
    const text = squash(decode(m[2]!.replace(/<[^>]+>/g, ' ')));
    if (text === '') continue;
    blocks.push({ kind: m[1]!.startsWith('h') ? 'heading' : 'paragraph', text });
  }
  return blocks;
}

async function fromPdf(bytes: Uint8Array): Promise<{ blocks: Block[]; pages: number }> {
  const extracted = await extractInWorker('pdf', bytes);
  const { totalPages, pages: text } = 'pages' in extracted ? extracted : { totalPages: 0, pages: [] };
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
