import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { onTestFinished, vi } from 'vitest';

export const advance = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

export function stubDragEvents() {
  vi.stubGlobal('requestAnimationFrame', (tick) => setTimeout(() => tick(performance.now()), 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal('window', Object.assign(new EventTarget(), window));
  vi.stubGlobal('document', new EventTarget());
}

// Record chained Gesture.Pan().onStart(...).onUpdate(...) calls so a test can replay them.
export function gestureBuilder(onSet) {
  return new Proxy(
    { callbacks: {} },
    {
      get(target, method, chain) {
        if (method === 'callbacks') return target.callbacks;
        return (value) => {
          target.callbacks[method] = value;
          onSet?.(method, value);
          return chain;
        };
      },
    }
  );
}

export function createHookRenderer(render, useHook) {
  function Probe(props) {
    useHook(props);
    return null;
  }
  return (props) => render(createElement(Probe, props));
}

// Mount providers and hooks without rendering host views.
export function createTestRoot(afterUnmount) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    afterUnmount?.();
  });
  return root;
}
