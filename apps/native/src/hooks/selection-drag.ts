export const HOLD_MS = 320;

// Ramp up over 120 ms, but stop immediately when leaving an edge. Cap the
// frame step so a delayed render can't cause a large jump on the next frame.
export function createSelectionScrollDelta() {
  let velocity = 0;
  return (y: number, top: number, bottom: number, elapsed: number) => {
    const edge = Math.min(72, (bottom - top) / 3);
    const distance = Math.max(0, Math.min(y - top, bottom - y));
    const direction = y < (top + bottom) / 2 ? -1 : 1;
    const ms = Math.max(0, Math.min(elapsed, 24));
    const limit = distance >= edge ? 0 : 1 - distance / edge;
    velocity = direction * Math.min(limit, Math.max(0, direction * velocity) + ms / 120);
    return (velocity * 540 * ms) / 1000;
  };
}

export function guardWebDrag(signal: AbortSignal, cancel: () => void, active = () => true) {
  const options = { capture: true, signal };
  window.addEventListener('blur', cancel, { signal });
  document.addEventListener('dragstart', (event) => event.preventDefault(), options);
  const prevent = (event: Event) => {
    if (active() && event.cancelable) event.preventDefault();
  };
  document.addEventListener('touchmove', prevent, { ...options, passive: false });
  document.addEventListener('contextmenu', prevent, options);
}
