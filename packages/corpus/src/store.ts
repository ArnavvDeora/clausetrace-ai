import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CorpusDocSchema, type CorpusDoc } from './schema.js';

/** Named by the URL, so re-mining the same page overwrites rather than duplicates. */
export function docFileName(sourceUrl: string): string {
  return `${createHash('sha256').update(sourceUrl).digest('hex').slice(0, 20)}.json`;
}

export async function writeDoc(dir: string, doc: CorpusDoc): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, docFileName(doc.sourceUrl)),
    `${JSON.stringify(doc, null, 2)}\n`,
    'utf8',
  );
}

export async function hasDoc(dir: string, sourceUrl: string): Promise<boolean> {
  try {
    await readFile(join(dir, docFileName(sourceUrl)), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Every file is parsed. A malformed document fails the whole read rather than being
 * skipped: silently seeding a corpus that is short a document makes retrieval numbers
 * wrong in a way nothing downstream can detect.
 */
export async function readDocs(dir: string): Promise<CorpusDoc[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort();
  } catch {
    return [];
  }

  const docs: CorpusDoc[] = [];
  for (const name of names) {
    const raw: unknown = JSON.parse(await readFile(join(dir, name), 'utf8'));
    const parsed = CorpusDocSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`invalid corpus document ${name}: ${parsed.error.message}`);
    docs.push(parsed.data);
  }
  return docs;
}
