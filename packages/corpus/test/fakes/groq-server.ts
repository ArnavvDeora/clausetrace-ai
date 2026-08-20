import { createServer, type Server } from 'node:http';

export interface GroqRequest {
  authorization: string;
  model: string;
  userMessage: string;
  responseFormat: string | undefined;
}

/**
 * `reply` returns the string that lands in choices[0].message.content — the model's
 * JSON answer — or a status to fail with.
 */
export async function startGroqServer(
  reply: (req: GroqRequest) => { content: string } | { status: number },
): Promise<{ baseUrl: string; requests: GroqRequest[]; close(): Promise<void> }> {
  const requests: GroqRequest[] = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const entry: GroqRequest = {
        authorization: req.headers.authorization ?? '',
        model: body.model,
        userMessage: body.messages[body.messages.length - 1].content,
        responseFormat: body.response_format?.type,
      };
      requests.push(entry);

      const answer = reply(entry);
      if ('status' in answer) {
        res.writeHead(answer.status, { 'content-type': 'application/json' }).end('{"error":"nope"}');
        return;
      }
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ choices: [{ message: { content: answer.content } }] }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
