import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

export function createQueryRoot({ fakeTimers = false } = {}) {
  if (fakeTimers) vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const root = createTestRoot(() => {
    client.clear();
    if (fakeTimers) vi.useRealTimers();
  });
  const render = (child) => root.render(createElement(QueryClientProvider, { client }, child));
  return { client, render };
}
