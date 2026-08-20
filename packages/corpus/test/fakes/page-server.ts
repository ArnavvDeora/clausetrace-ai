import { createServer, type Server } from 'node:http';

/** A real HTTP server serving canned HTML — no network, no mocked fetch. */
export async function startPageServer(
  pages: Record<string, { status?: number; body: string }>,
): Promise<{ baseUrl: string; close(): Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const page = pages[req.url ?? ''];
    if (page === undefined) {
      res.writeHead(404).end('missing');
      return;
    }
    res.writeHead(page.status ?? 200, { 'content-type': 'text/html' }).end(page.body);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export function postMortemHtml(title: string, paragraphs: string[]): string {
  const body = paragraphs.map((p) => `<p>${p}</p>`).join('\n');
  return `<!doctype html><html><head><title>${title}</title></head>
    <body><nav>site navigation that is not article content</nav>
    <article><h1>${title}</h1>${body}</article>
    <footer>cookie banner</footer></body></html>`;
}
