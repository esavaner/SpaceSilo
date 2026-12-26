export const HOLD_MS = 320;

// Accelerate up to 720 px/s at either edge. A slow frame must not skip whole rows.
export function selectionScrollDelta(y: number, top: number, bottom: number, elapsed: number, edgeLimit = Infinity) {
  const edge = Math.min(72, edgeLimit);
  const up = y <= top + edge;
  const distance = Math.max(0, up ? y - top : bottom - y);
  if (distance >= edge) return 0;
  const speed = (up ? -720 : 720) * (1 - distance / edge);
  return (speed * Math.min(elapsed, 32)) / 1000;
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
