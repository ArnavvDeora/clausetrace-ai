import '@testing-library/jest-dom/vitest';

// jsdom has no ResizeObserver, which react-resizable-panels measures its group with.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

// A desktop window: the meeting room shows columns from 1100 px and tabs below it.
Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1400 });
