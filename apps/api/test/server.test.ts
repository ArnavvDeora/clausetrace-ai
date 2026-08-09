import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createServer } from '../src/server.js';

describe('GET /api/health', () => {
  it('returns ok with a service name', async () => {
    const res = await request(createServer()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'clausetrace-api' });
  });
});

describe('unknown routes', () => {
  it('returns 404 with a json body', async () => {
    const res = await request(createServer()).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });
});
