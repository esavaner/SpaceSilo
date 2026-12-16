import type { UploadConflict } from '@repo/shared/common';
import { useEffect, useRef, useState } from 'react';

type Action = UploadConflict | 'cancel';

export const useUploadCollision = <T extends { id: string }>() => {
  const [collision, setCollision] = useState<T | null>(null);
  const pending = useRef(new Map<string, (action: Action) => void>());
  const mounted = useRef(true);

  const requestCollision = (next: T) =>
    new Promise<Action>((resolve) => {
      if (!mounted.current) return resolve('cancel');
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

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current.forEach((resolve) => resolve('cancel'));
      pending.current.clear();
    };
  }, []);

  return { collision, requestCollision, resolveCollision };
};
