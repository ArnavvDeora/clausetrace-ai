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
