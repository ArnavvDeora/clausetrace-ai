import type { Express, Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { MAX_KEYTERM_TOKENS } from '@clausetrace/nlp';
import { principalOf } from '../auth/roles.js';
import {
  ACCEPTED_CAP, addTerm, cleanSoundsLike, cleanTerm, listGlossary, markSent, updateTerm,
} from '../db/glossary-terms.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SoundsLike = z.array(z.string().max(200)).max(20);
const AddSchema = z.object({ term: z.string().max(200), soundsLike: SoundsLike.default([]) });
const PatchSchema = z
  .object({ term: z.string().max(200).optional(), soundsLike: SoundsLike.optional(), status: z.enum(['accepted', 'dismissed']).optional() })
  .refine((p) => p.term !== undefined || p.soundsLike !== undefined || p.status !== undefined);
const BAD_TERM = { error: 'invalid_term', message: 'A term is 2 to 40 characters.' };

/** A write that failed: the data layer's "not a term" is the caller's 400, anything else is ours. */
function writeFailed(res: Response, route: string, err: unknown): void {
  if (err instanceof Error && err.message === 'invalid glossary term') {
    res.status(400).json(BAD_TERM);
    return;
  }
  console.error(JSON.stringify({ msg: 'glossary write failed', route }), err);
  res.status(500).json({ error: 'write_failed' });
}

export function mountGlossaryRoutes(
  app: Express,
  d: {
    pool: Pool;
    orgOf: (req: Request) => string | null;
    /** Editing is a Member's (spec role matrix, "edit glossary"); reads are anyone's in the team. */
    requireWrite?: RequestHandler<any>;
    /** After every write, so the team's repair rules and spelling reference reload. */
    onChanged?: (orgId: string) => void;
  },
): void {
  const write: RequestHandler<any> = d.requireWrite ?? ((_req, _res, next) => next());
  /** The token's org; in development, with no token, the query's. */
  const orgFor = (req: Request): string | null => {
    const org = d.orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
    return UUID.test(org) ? org : null;
  };

  app.get('/api/glossary', (req, res) => {
    const orgId = orgFor(req);
    if (orgId === null) {
      res.status(400).json({ error: 'invalid_org' });
      return;
    }
    void listGlossary(d.pool, orgId)
      .then(({ suggested, accepted }) =>
        res.json({ suggested, accepted: markSent(accepted), cap: { terms: ACCEPTED_CAP, tokens: MAX_KEYTERM_TOKENS } }),
      )
      .catch((err: unknown) => {
        console.error(JSON.stringify({ msg: 'glossary read failed', route: 'GET /api/glossary' }), err);
        res.status(500).json({ error: 'read_failed' });
      });
  });

  app.post('/api/glossary', write, (req, res) => {
    const orgId = orgFor(req);
    const parsed = AddSchema.safeParse(req.body);
    if (orgId === null || !parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const term = cleanTerm(parsed.data.term);
    if (term === null) {
      res.status(400).json(BAD_TERM);
      return;
    }
    void addTerm(d.pool, orgId, { term, soundsLike: cleanSoundsLike(parsed.data.soundsLike), createdBy: principalOf(req)?.userId ?? null })
      .then(({ term: saved, created }) => {
        d.onChanged?.(orgId);
        res.status(created ? 201 : 200).json({ term: saved });
      })
      .catch((err: unknown) => writeFailed(res, 'POST /api/glossary', err));
  });

  app.patch('/api/glossary/:id', write, (req, res) => {
    const orgId = orgFor(req);
    const parsed = PatchSchema.safeParse(req.body);
    if (orgId === null || !UUID.test(req.params.id) || !parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const term = parsed.data.term === undefined ? undefined : cleanTerm(parsed.data.term);
    if (term === null) {
      res.status(400).json(BAD_TERM);
      return;
    }
    void updateTerm(d.pool, orgId, req.params.id, {
      ...(term !== undefined ? { term } : {}),
      ...(parsed.data.soundsLike !== undefined ? { soundsLike: cleanSoundsLike(parsed.data.soundsLike) } : {}),
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
    })
      .then((saved) => {
        if (saved === null) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        if (saved === 'duplicate') {
          res.status(409).json({ error: 'duplicate', message: 'That term is already in the glossary.' });
          return;
        }
        d.onChanged?.(orgId);
        res.json({ term: saved });
      })
      .catch((err: unknown) => writeFailed(res, 'PATCH /api/glossary/:id', err));
  });
}
