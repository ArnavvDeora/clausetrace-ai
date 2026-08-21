// A stand-in for a local faster-whisper server, run as its own process.
//
// It has to be a separate process: the e2e spec drives the ingest worker with
// execFileSync, which blocks the test process's event loop — a server living there
// could never answer the request the worker is waiting on, and both would hang.
//
// Binds an ephemeral port and prints it, so a stale copy of itself can never make a
// CI run fail with EADDRINUSE.
//
// Usage: node e2e/fake-whisper.mjs
import { createServer } from 'node:http';

let windows = 0;

const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    windows += 1;
    const body = Buffer.concat(chunks);
    // A window that arrived without a WAV header is a bug worth failing on rather
    // than transcribing around.
    const heard = body.includes(Buffer.from('RIFF'))
      ? 'pg-primary connections are pinned at max'
      : 'MISSING WAV HEADER';
    console.log(JSON.stringify({ msg: 'window', n: windows, bytes: body.length }));
    res.writeHead(200, { 'content-type': 'application/json' });
    // Only the first window has words in it; the rest are the silence that the
    // committed fixture actually contains.
    res.end(JSON.stringify({ text: windows === 1 ? heard : '' }));
  });
});

server.listen(0, '127.0.0.1', () => console.log(`ready ${server.address().port}`));
