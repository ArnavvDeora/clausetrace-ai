import type { Express, Request, RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { getMeeting } from '../db/meetings.js';
import { attachDocument, attachedDocuments, detachDocument } from '../db/meeting-documents.js';

const IdSchema = z.string().uuid();
const AttachSchema = z.object({ documentId: IdSchema });

export function mountMeetingDocumentRoutes(
  app: Express,
  d: {
    pool: Pool;
    /** Null in development: every org is visible. */
    orgOf: (req: Request) => string | null;
    /** Attach and detach are a Member's (spec role matrix); reading is anyone's in the team. */
    requireWrite: RequestHandler<any>;
    userOf: (req: Request) => string | null;
    onAttached?: (meetingId: string, documentIds: string[]) => void;
  },
): void {
  /** The meeting's org when the caller may see it; null is "not there", as for another team's. */
  async function meetingOrg(req: Request, id: string): Promise<string | null> {
    const meeting = await getMeeting(d.pool, id);
    const org = d.orgOf(req);
    return meeting !== null && (org === null || meeting.orgId === org) ? meeting.orgId : null;
  }

  /** A malformed id is a bad request, answered before any query (Postgres would raise a 500). */
  const badId = (res: import('express').Response): void => void res.status(400).json({ error: 'invalid_id' });

  app.get('/api/meetings/:id/documents', (req, res) => {
    if (!IdSchema.safeParse(req.params.id).success) return badId(res);
    void (async () => {
      if ((await meetingOrg(req, req.params.id)) === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.json(await attachedDocuments(d.pool, req.params.id));
    })().catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.post('/api/meetings/:id/documents', d.requireWrite, (req, res) => {
    if (!IdSchema.safeParse(req.params.id).success) return badId(res);
    const parsed = AttachSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const meetingId = req.params.id;
    void (async () => {
      const orgId = await meetingOrg(req, meetingId);
      if (orgId === null) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const outcome = await attachDocument(d.pool, {
        orgId,
        meetingId,
        documentId: parsed.data.documentId,
        attachedBy: d.userOf(req),
      });
      if (outcome === 'not_found') {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      if (outcome === 'too_many') {
        res.status(409).json({ error: 'too_many_documents', message: 'A meeting can have up to 10 documents.' });
        return;
      }
      if (outcome === 'attached') d.onAttached?.(meetingId, [parsed.data.documentId]);
      res.status(outcome === 'attached' ? 201 : 200).json({ documents: await attachedDocuments(d.pool, meetingId) });
    })().catch(() => res.status(500).json({ error: 'attach_failed' }));
  });

  app.delete('/api/meetings/:id/documents/:documentId', d.requireWrite, (req, res) => {
    const { id, documentId } = req.params;
    if (!IdSchema.safeParse(id).success || !IdSchema.safeParse(documentId).success) return badId(res);
    void (async () => {
      const orgId = await meetingOrg(req, id);
      if (orgId === null || !(await detachDocument(d.pool, orgId, id, documentId))) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      res.status(204).end();
    })().catch(() => res.status(500).json({ error: 'detach_failed' }));
  });
}
