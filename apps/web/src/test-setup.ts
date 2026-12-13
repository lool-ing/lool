// Authored for lool. Not ported from upstream.
//
// jsdom has no ResizeObserver, and Svelte's bind:clientHeight needs one.
// Measured sizes stay 0 in component tests; e2e checks the real layout.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof ResizeObserver;

// jsdom does not scroll: screens that bring a message into view still mount.
// Files on the node environment have no Element.
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ??= function (): void {};
