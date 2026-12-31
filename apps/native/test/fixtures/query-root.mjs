import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';
import { cachedClient } from './query-cache';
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
  const client = cachedClient({ retry: false, staleTime });
  const wrap = (child) => createElement(QueryClientProvider, { client }, child);
  return { client, ...createTestRoot(fakeTimers ? () => vi.useRealTimers() : undefined, wrap) };
}
