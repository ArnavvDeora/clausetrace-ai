import { describe, it, expect } from 'vitest';
import { rms, createVadGate } from '../src/audio/vad.js';

function tone(sampleCount: number, amplitude: number): Buffer {
  const b = Buffer.alloc(sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) b.writeInt16LE(amplitude, i * 2);
  return b;
}

const silence = (n: number) => tone(n, 0);
const speech = (n: number) => tone(n, 4000);

describe('rms', () => {
  it('is zero for digital silence', () => {
    expect(rms(silence(160))).toBe(0);
  });

  it('equals the amplitude of a constant signal', () => {
    expect(Math.round(rms(tone(160, 1000)))).toBe(1000);
  });

  it('is zero for an empty buffer rather than NaN', () => {
    expect(rms(Buffer.alloc(0))).toBe(0);
  });
});

describe('createVadGate', () => {
  it('drops silence before any speech is seen', () => {
    const gate = createVadGate();
    expect(gate(silence(320), 20)).toBe(false);
  });

  it('passes speech above the threshold', () => {
    const gate = createVadGate();
    expect(gate(speech(320), 20)).toBe(true);
  });

  it('keeps passing during the hangover after speech stops', () => {
    const gate = createVadGate({ hangoverMs: 100 });
    expect(gate(speech(320), 20)).toBe(true);
    // 4 x 20ms = 80ms of silence, still inside the 100ms hangover
    for (let i = 0; i < 4; i++) expect(gate(silence(320), 20)).toBe(true);
  });

  it('closes once the hangover expires', () => {
    const gate = createVadGate({ hangoverMs: 100 });
    gate(speech(320), 20);
    for (let i = 0; i < 5; i++) gate(silence(320), 20); // 100ms consumed
    expect(gate(silence(320), 20)).toBe(false);
  });

  it('reopens the hangover on new speech', () => {
    const gate = createVadGate({ hangoverMs: 100 });
    gate(speech(320), 20);
    gate(silence(320), 20);
    expect(gate(speech(320), 20)).toBe(true);
    for (let i = 0; i < 4; i++) expect(gate(silence(320), 20)).toBe(true);
  });

  it('honours a custom threshold', () => {
    const gate = createVadGate({ thresholdRms: 5000 });
    expect(gate(speech(320), 20)).toBe(false); // 4000 < 5000
  });
});
