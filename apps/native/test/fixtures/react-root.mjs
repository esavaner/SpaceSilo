import { act, Children, createElement, Fragment, isValidElement, useId, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, onTestFinished, vi } from 'vitest';

export const advance = (ms) => act(async () => vi.advanceTimersByTimeAsync(ms));

// Read the props of mounted children, including children reused without a new render.
export function trackComponent(render = () => null) {
  const mounted = new Map();
  function Component(props) {
    const id = useId();
    useLayoutEffect(() => {
      mounted.set(id, props);
      return () => {
        mounted.delete(id);
      };
    }, [id, props]);
    return render(props);
  }
  Component.all = () => [...mounted.values()];
  Component.instanceId = () => {
    if (mounted.size > 1) throw new Error('Multiple components mounted. Select one from all().');
    return mounted.keys().next().value;
  };
  Component.current = () => mounted.get(Component.instanceId());
  return Component;
}

export function trackText() {
  const Text = trackComponent(({ children }) => Children.toArray(children).filter(isValidElement));
  for (const variant of ['H2', 'H3', 'L', 'M', 'S', 'Label', 'Button', 'Caption']) Text[variant] = Text;
  const labels = () =>
    Text.all().map(({ children }) =>
      Children.toArray(children)
        .filter((child) => !isValidElement(child))
        .join('')
    );
  return { Text, labels };
}

// A label can come from an icon's accessible name, a field, or text beside an icon.
export function trackControls() {
  const Control = trackComponent();
  const name = ({ accessibilityLabel, label, children }) =>
    accessibilityLabel ??
    label ??
    Children.toArray(children)
      .map((child) => child.props?.children ?? child)
      .find((child) => typeof child === 'string');
  const get = (label) => {
    const matches = Control.all().filter((props) => name(props) === label);
    if (matches.length > 1) throw new Error(`Multiple controls labelled "${label}"`);
    return matches[0];
  };
  const press = async (label) => {
    const control = get(label);
    expect(control, label).toBeDefined();
    expect(control.disabled, label).toBeFalsy();
    expect(control.loading, label).toBeFalsy();
    await act(async () => control.onPress());
  };
  return { Control, get, has: (label) => !!get(label), labels: () => Control.all().map(name), press };
}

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

// Mount providers and hooks without rendering host views.
export function createTestRoot(afterUnmount, wrap = (element) => element) {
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
  const render = (element) => act(() => root.render(wrap(element)));
  const renderAsync = (element) => act(async () => root.render(wrap(element)));
  function renderHook(useHook, Provider = Fragment) {
    function Probe(props) {
      useHook(props);
      return null;
    }
    return (props) => renderAsync(createElement(Provider, null, createElement(Probe, props)));
  }
  return { render, renderAsync, renderHook };
}
