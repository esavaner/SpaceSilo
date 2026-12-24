import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { vi } from 'vitest';
import { createHookRenderer, createTestRoot } from './react-root.mjs';

export function createQueryRoot({ fakeTimers = false, staleTime = Infinity } = {}) {
  if (fakeTimers) vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  const root = createTestRoot(() => {
    client.clear();
    if (fakeTimers) vi.useRealTimers();
  });
  const render = (child) => act(async () => root.render(createElement(QueryClientProvider, { client }, child)));
  return { client, render, renderHook: (useHook) => createHookRenderer(render, useHook) };
}
