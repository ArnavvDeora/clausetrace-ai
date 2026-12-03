/**
 * Text from an uploaded document is untrusted: it goes into a prompt only through these.
 * No `<` survives (no tag can open) and the text stays on one line.
 */
export const defang = (text: string): string => text.replaceAll('<', '‹').replace(/\s+/g, ' ').trim();

/** Inside its quotes the text may not close them, so it cannot fake a source number or a transcript header on its line. */
export const quoted = (text: string): string => defang(text).replaceAll('"', '”');
