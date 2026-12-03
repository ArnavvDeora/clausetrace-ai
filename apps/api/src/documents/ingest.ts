import { createHash } from 'node:crypto';
import type { DocumentKind } from '@clausetrace/shared';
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
  ingest(orgId: string, filename: string, bytes: Uint8Array, kind?: DocumentKind): Promise<{ document: DocumentRow; created: boolean }>;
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
  input: { orgId: string; filename: string; bytes: Uint8Array; kind?: DocumentKind },
): Promise<{ document: DocumentRow; created: boolean }> {
  const format = formatOf(input.filename);
  if (format === null) {
    throw new DocumentError(415, 'unsupported_type', 'Upload a PDF, Word (.docx), Markdown or text file.');
  }
  if (input.bytes.byteLength > MAX_BYTES) {
    throw new DocumentError(413, 'too_large', 'Files can be up to 10 MB.');
  }

  let parsed: Awaited<ReturnType<typeof toBlocks>>;
  try {
    parsed = await toBlocks(format, input.bytes);
  } catch (err) {
    console.warn(JSON.stringify({ msg: 'document parse failed', name: input.filename }), err);
    throw new DocumentError(422, 'no_text', 'Could not read this file. Is it damaged or password-protected?');
  }
  const { blocks, pages } = parsed;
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
    ...(input.kind ? { kind: input.kind } : {}),
  });
}
