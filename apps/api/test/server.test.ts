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

describe('cross-origin access', () => {
  it('allows the browser to read the api from another origin', async () => {
    // The dashboard is served from Vercel and the api from Fly, so every request
    // the browser makes is cross-origin. Without this header the header bar, the
    // close button and search all fail in production while socket.io keeps working.
    const res = await request(createServer())
      .get('/api/health')
      .set('Origin', 'https://clausetrace.vercel.app');
    expect(res.headers['access-control-allow-origin']).toBeDefined();
  });

  it('answers a preflight so a POST with a json body is permitted', async () => {
    const res = await request(createServer())
      .options('/api/incidents/abc/close')
      .set('Origin', 'https://clausetrace.vercel.app')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-methods']).toContain('POST');
    expect(res.headers['access-control-allow-headers']).toMatch(/content-type/i);
  });

  it('echoes the configured origin rather than a wildcard when one is set', async () => {
    const res = await request(createServer({ corsOrigin: 'https://clausetrace.vercel.app' }))
      .get('/api/health')
      .set('Origin', 'https://clausetrace.vercel.app');
    expect(res.headers['access-control-allow-origin']).toBe('https://clausetrace.vercel.app');
  });
});
