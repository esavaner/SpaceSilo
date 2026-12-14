import { act, createElement } from 'react';
import { expect, it } from 'vitest';
import { useUploadCollision } from '../src/hooks/useUploadCollision';
import { createTestRoot } from './react-root.mjs';

it('ignores stale collision answers and cancels pending prompts on unmount', async () => {
  const root = createTestRoot();
  let queue;
  function Probe() {
    queue = useUploadCollision();
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  let answer;
  await act(async () => {
    answer = queue.requestCollision({ id: 'a' });
    queue.resolveCollision('a', 'skip');
  });
  await expect(answer).resolves.toBe('skip');
  await act(async () => {
    answer = queue.requestCollision({ id: 'b' });
    queue.resolveCollision('a', 'replace');
  });
  expect(queue.collision.id).toBe('b');
  await act(async () => root.render(null));
  await expect(answer).resolves.toBe('cancel');
});
