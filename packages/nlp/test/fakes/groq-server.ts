import { createServer, type Server } from 'node:http';

export interface GroqCall {
  authorization: string;
  model: string;
  userMessage: string;
}

/** The same shape as the corpus package's fake: a real server speaking the real protocol. */
export async function startGroqServer(
  reply: (call: GroqCall) => { content: string } | { status: number },
): Promise<{ baseUrl: string; calls: GroqCall[]; close(): Promise<void> }> {
  const calls: GroqCall[] = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const call: GroqCall = {
        authorization: req.headers.authorization ?? '',
        model: body.model,
        userMessage: body.messages[body.messages.length - 1].content,
      };
      calls.push(call);

      const answer = reply(call);
      if ('status' in answer) {
        res.writeHead(answer.status, { 'content-type': 'application/json' }).end('{}');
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
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
