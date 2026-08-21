import { describe, it, expect } from 'vitest';
import { pcmToWav } from '../src/index.js';

const pcm = new Uint8Array([0x01, 0x00, 0xff, 0x7f]); // two Int16LE samples

describe('pcmToWav', () => {
  it('prefixes the canonical 44-byte header', () => {
    expect(pcmToWav(pcm)).toHaveLength(44 + pcm.length);
  });

  it('writes the RIFF and WAVE markers', () => {
    const wav = Buffer.from(pcmToWav(pcm));
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
  });

  it('declares the file size as everything after the first eight bytes', () => {
    const wav = Buffer.from(pcmToWav(pcm));
    expect(wav.readUInt32LE(4)).toBe(36 + pcm.length);
  });

  it('declares 16-bit mono pcm', () => {
    const wav = Buffer.from(pcmToWav(pcm));
    expect(wav.subarray(12, 16).toString('ascii')).toBe('fmt ');
    expect(wav.readUInt32LE(16)).toBe(16); // fmt chunk size
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt16LE(34)).toBe(16); // bits per sample
  });

  it('defaults to the pipeline sample rate of 16 kHz', () => {
    const wav = Buffer.from(pcmToWav(pcm));
    expect(wav.readUInt32LE(24)).toBe(16_000);
  });

  it('derives byte rate and block align from the format', () => {
    // A server that trusts these fields and gets them wrong plays the audio at the
    // wrong speed, which reads as a transcription that is simply bad.
    const wav = Buffer.from(pcmToWav(pcm));
    expect(wav.readUInt32LE(28)).toBe(16_000 * 2); // sampleRate * channels * bytes
    expect(wav.readUInt16LE(32)).toBe(2);
  });

  it('honours a different sample rate', () => {
    const wav = Buffer.from(pcmToWav(pcm, 48_000));
    expect(wav.readUInt32LE(24)).toBe(48_000);
    expect(wav.readUInt32LE(28)).toBe(48_000 * 2);
  });

  it('declares the data chunk length and carries the samples unchanged', () => {
    const wav = Buffer.from(pcmToWav(pcm));
    expect(wav.subarray(36, 40).toString('ascii')).toBe('data');
    expect(wav.readUInt32LE(40)).toBe(pcm.length);
    expect(wav.subarray(44)).toEqual(Buffer.from(pcm));
  });

  it('produces a valid header for an empty payload', () => {
    const wav = Buffer.from(pcmToWav(new Uint8Array()));
    expect(wav).toHaveLength(44);
    expect(wav.readUInt32LE(40)).toBe(0);
  });
});
