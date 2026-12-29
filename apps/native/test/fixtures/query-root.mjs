import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

// Read the initial hook result without running effects or starting queries.
export function capture(client, useHook, Provider = Fragment) {
  let result;
  function Probe() {
    result = useHook();
    return null;
  }
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(Provider, null, createElement(Probe)))
  );
  return result;
}

export function createQueryRoot({ fakeTimers = false, staleTime = Infinity } = {}) {
  if (fakeTimers) vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  const cleanup = () => {
    client.clear();
    if (fakeTimers) vi.useRealTimers();
  };
  const wrap = (child) => createElement(QueryClientProvider, { client }, child);
  return { client, ...createTestRoot(cleanup, wrap) };
}
