// apps/api/src/routes/analytics.ts
import type { Express, Request } from 'express';
import type { Pool } from 'pg';
import { clampDays } from '../analytics/compute.js';
import { readMeetingAnalytics, readTeamAnalytics } from '../db/analytics.js';
import { getMeeting } from '../db/meetings.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read-only, computed from what is stored: no model is called. */
export function mountAnalyticsRoutes(app: Express, d: { pool: Pool; orgOf: (req: Request) => string | null }): void {
  app.get('/api/analytics', (req, res) => {
    const orgId = d.orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
    if (!UUID.test(orgId)) {
      res.status(400).json({ error: 'invalid_org' });
      return;
    }
    void readTeamAnalytics(d.pool, orgId, clampDays(req.query.days))
      .then((a) => res.json(a))
      .catch((err) => {
        console.error(JSON.stringify({ msg: 'analytics failed' }), err);
        res.status(500).json({ error: 'analytics_failed' });
      });
  });

  // Same rule as GET /api/meetings/:id: another team's meeting is "not found", not "forbidden".
  app.get('/api/meetings/:id/analytics', (req, res) => {
    const id = req.params.id;
    if (!UUID.test(id)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    void (async () => {
      const meeting = await getMeeting(d.pool, id);
      const org = d.orgOf(req);
      if (meeting === null || (org !== null && meeting.orgId !== org)) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const a = await readMeetingAnalytics(d.pool, id);
      if (a === null) res.status(404).json({ error: 'not_found' });
      else res.json(a);
    })().catch((err) => {
      console.error(JSON.stringify({ msg: 'meeting analytics failed' }), err);
      res.status(500).json({ error: 'analytics_failed' });
    });
  });
}
