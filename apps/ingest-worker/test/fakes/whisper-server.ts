import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface WhisperCall {
  contentType: string;
  /** The raw multipart body, so a test can assert what was actually uploaded. */
  body: Buffer;
  model: string | null;
}

export interface FakeWhisper {
  baseUrl: string;
  calls: WhisperCall[];
  close(): Promise<void>;
}

/** Reads a field's value out of a multipart body without a parser dependency. */
function field(body: Buffer, name: string): string | null {
  const text = body.toString('latin1');
  const marker = `name="${name}"`;
  const at = text.indexOf(marker);
  if (at === -1) return null;
  const start = text.indexOf('\r\n\r\n', at);
  if (start === -1) return null;
  const end = text.indexOf('\r\n--', start + 4);
  return text.slice(start + 4, end === -1 ? undefined : end);
}

/**
 * Stands in for a local faster-whisper server exposing OpenAI's
 * /v1/audio/transcriptions. `reply` decides what each call returns, so a test can
 * make the second window fail without touching the transcriber.
 */
export async function startFakeWhisper(
  reply: (call: number) => { status?: number; text?: string },
): Promise<FakeWhisper> {
  const calls: WhisperCall[] = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      calls.push({
        contentType: req.headers['content-type'] ?? '',
        body,
        model: field(body, 'model'),
      });

      const answer = reply(calls.length);
      if (answer.status !== undefined && answer.status >= 400) {
        res.writeHead(answer.status).end('nope');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: answer.text ?? '' }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
