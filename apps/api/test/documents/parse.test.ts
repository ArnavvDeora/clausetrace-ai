import { describe, it, expect } from 'vitest';
import { extractInWorker, formatOf, toBlocks } from '../../src/documents/parse.js';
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

describe('extractInWorker', () => {
  it('reads a PDF in a worker thread', async () => {
    const result = await extractInWorker('pdf', minimalPdf([['Retention', 'Logs are kept for 90 days.']]));
    expect(result).toMatchObject({ ok: true, totalPages: 1 });
  });

  it('gives up on a file that takes too long, rather than holding a thread', async () => {
    // Starting a worker alone takes longer than a millisecond, so this always times out.
    await expect(extractInWorker('pdf', minimalPdf([['slow']]), 1)).rejects.toThrow(/longer than 1 ms/);
  });

  it('reports a damaged file as an error', async () => {
    await expect(extractInWorker('pdf', new TextEncoder().encode('not a pdf'))).rejects.toThrow();
  });
});
