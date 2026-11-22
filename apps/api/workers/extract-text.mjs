// Runs in a worker thread, so reading a large PDF or Word file never holds up the api's
// event loop (live transcripts, sockets). Plain JavaScript and outside src/: the same file
// is found from src/ under Vitest and from dist/ in production, with no build step.
//
// In:  { format: 'pdf' | 'docx', bytes: Uint8Array }
// Out: { ok: true, pages: string[], totalPages } for a PDF, { ok: true, html } for Word,
//      or { ok: false, message } when the file cannot be read.
import { parentPort, workerData } from 'node:worker_threads';
import { extractText, getDocumentProxy } from 'unpdf';
import mammoth from 'mammoth';

async function extract({ format, bytes }) {
  if (format === 'pdf') {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    return { ok: true, pages: text, totalPages };
  }
  if (format === 'docx') {
    const { value } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) });
    return { ok: true, html: value };
  }
  return { ok: false, message: `unsupported format: ${format}` };
}

extract(workerData)
  .then((result) => parentPort.postMessage(result))
  .catch((err) => parentPort.postMessage({ ok: false, message: String(err?.message ?? err) }));
