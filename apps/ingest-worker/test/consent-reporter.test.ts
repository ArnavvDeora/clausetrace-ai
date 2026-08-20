import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { reportConsent } from '../src/consent.js';

interface Received {
  method: string;
  url: string;
  body: string;
}

let server: Server | undefined;

/** A real HTTP server, so the test exercises the actual request the worker sends. */
async function listen(
  handler: (req: Received) => { status: number },
): Promise<{ baseUrl: string; received: Received[] }> {
  const received: Received[] = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const entry = {
        method: req.method ?? '',
        url: req.url ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
      };
      received.push(entry);
      res.writeHead(handler(entry).status).end();
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { baseUrl: `http://127.0.0.1:${port}`, received };
}

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) return resolve();
    server.close(() => resolve());
  });
  server = undefined;
});

describe('reportConsent', () => {
  it('posts the consent message id to the incident consent endpoint', async () => {
    const { baseUrl, received } = await listen(() => ({ status: 204 }));

    await reportConsent(baseUrl, 'a1b2c3d4-0000-4000-8000-00000000beef', 'msg-42');

    expect(received).toHaveLength(1);
    expect(received[0].method).toBe('POST');
    expect(received[0].url).toBe('/api/incidents/a1b2c3d4-0000-4000-8000-00000000beef/consent');
    expect(JSON.parse(received[0].body)).toEqual({ messageId: 'msg-42' });
  });

  it('rejects when the api refuses the report', async () => {
    const { baseUrl } = await listen(() => ({ status: 404 }));

    await expect(reportConsent(baseUrl, 'missing-incident', 'msg-1')).rejects.toThrow(/404/);
  });
});
