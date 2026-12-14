import type { UploadConflict } from '@repo/shared/common';
import { useEffect, useRef, useState } from 'react';

type Action = UploadConflict | 'cancel';

export const useUploadCollision = <T extends { id: string }>() => {
  const [collision, setCollision] = useState<T | null>(null);
  const pending = useRef(new Map<string, (action: Action) => void>());

  const requestCollision = (next: T) =>
    new Promise<Action>((resolve) => {
      pending.current.set(next.id, resolve);
      setCollision(next);
    });

  const resolveCollision = (id: string, action: Action) => {
    const resolve = pending.current.get(id);
    if (!resolve) return;
    pending.current.delete(id);
    setCollision((current) => (current?.id === id ? null : current));
    resolve(action);
  };

  useEffect(() => () => pending.current.forEach((resolve) => resolve('cancel')), []);

  return { collision, requestCollision, resolveCollision };
};
