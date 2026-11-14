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
