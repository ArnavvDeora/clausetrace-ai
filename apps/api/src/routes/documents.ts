import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { Pool } from 'pg';
import { DocumentKindSchema } from '@clausetrace/shared';
import { deleteDocument, listDocuments, setDocumentKind } from '../db/documents.js';
import { DocumentError, MAX_BYTES, type DocumentIngest } from '../documents/ingest.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function mountDocumentRoutes(
  app: Express,
  d: {
    pool: Pool;
    ingest: DocumentIngest | undefined;
    orgOf: (req: Request) => string | null;
    /** Upload and delete are a Member's (spec role matrix); reads are anyone's in the team. */
    requireWrite?: RequestHandler<any>;
  },
): void {
  const write: RequestHandler<any> = d.requireWrite ?? ((_req, _res, next) => next());
  /** The token's org; in development, with no token, the query's. */
  const orgFor = (req: Request): string | null => {
    const org = d.orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
    return UUID.test(org) ? org : null;
  };

  // The file is the body, as sent: no multipart parser, and nothing written to disk.
  // One byte over the limit is let through so ingest, not the parser, says "too large".
  // Far over the limit the parser itself refuses; that refusal is JSON too, not an HTML page.
  const parseRaw = express.raw({ type: () => true, limit: MAX_BYTES + 1 });
  const raw = (req: Request, res: Response, next: NextFunction): void => {
    parseRaw(req, res, (err?: unknown) => {
      if (err !== undefined && err !== null && (err as { type?: unknown }).type === 'entity.too.large') {
        res.status(413).json({ error: 'too_large', message: 'Files can be up to 10 MB.' });
        return;
      }
      next(err);
    });
  };

  app.post('/api/documents', write, raw, (req, res) => {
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
    const kindParam = typeof req.query.kind === 'string' ? req.query.kind : undefined;
    const kind = kindParam === undefined ? undefined : DocumentKindSchema.safeParse(kindParam);
    if (kind !== undefined && !kind.success) {
      res.status(400).json({ error: 'invalid_kind' });
      return;
    }
    const ingest = d.ingest;
    void ingest
      .ingest(orgId, name, new Uint8Array(req.body), kind?.data)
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

  app.patch('/api/documents/:id', write, (req, res) => {
    const orgId = orgFor(req);
    const kind = DocumentKindSchema.safeParse((req.body as { kind?: unknown } | undefined)?.kind);
    if (orgId === null || !UUID.test(req.params.id) || !kind.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    void setDocumentKind(d.pool, orgId, req.params.id, kind.data)
      .then((document) => (document ? res.json({ document }) : res.status(404).json({ error: 'not_found' })))
      .catch(() => res.status(500).json({ error: 'update_failed' }));
  });

  app.delete('/api/documents/:id', write, (req, res) => {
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
