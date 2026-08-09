import express, { type Express } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import { createIncident, getIncident } from './db/incidents.js';

const CreateIncidentSchema = z.object({
  orgId: z.string().uuid(),
  title: z.string().min(1),
  severity: z.string().min(1).default('SEV-3'),
});

export interface ServerDeps {
  pool?: Pool;
  /** Starts (or no-ops on) a stream consumer for this incident. */
  onConsume?: (incidentId: string) => void;
}

export function createServer(deps: ServerDeps = {}): Express {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'clausetrace-api' });
  });

  if (deps.pool) {
    const pool = deps.pool;

    app.post('/api/incidents', (req, res) => {
      const parsed = CreateIncidentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void createIncident(pool, parsed.data)
        .then((id) => res.status(201).json({ id }))
        .catch(() => res.status(500).json({ error: 'create_failed' }));
    });

    app.get('/api/incidents/:id', (req, res) => {
      void getIncident(pool, req.params.id)
        .then((row) => (row ? res.json(row) : res.status(404).json({ error: 'not_found' })))
        .catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    app.post('/api/incidents/:id/consume', (req, res) => {
      if (!deps.onConsume) {
        res.status(501).json({ error: 'consumer_not_available' });
        return;
      }
      deps.onConsume(req.params.id);
      res.status(202).json({ consuming: req.params.id });
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  return app;
}
