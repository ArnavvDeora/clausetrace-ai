import '@testing-library/jest-dom/vitest';

// jsdom has no ResizeObserver, which react-resizable-panels measures its group with.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}
