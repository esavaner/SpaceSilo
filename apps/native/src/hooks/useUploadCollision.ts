import type { UploadConflict } from '@repo/shared/common';
import { useEffect, useRef, useState } from 'react';

type Action = UploadConflict | 'cancel';
type Resolve = (action: Action, all?: boolean) => void;

export const useUploadCollision = <T extends { id: string; canReplace: boolean }>() => {
  type Prompt = T & { batchId?: string };
  const [collision, setCollision] = useState<Prompt | null>(null);
  const pending = useRef(new Map<string, Resolve>());
  const choices = useRef(new Map<string, { action: UploadConflict; lastId: string }>());
  const mounted = useRef(true);

  const requestCollision = (next: Prompt) =>
    new Promise<Action>((resolve) => {
      if (!mounted.current) return resolve('cancel');
      const { id, batchId } = next;
      const choice = batchId && choices.current.get(batchId);
      // Recheck with the user if the same item collides again after a decision.
      if (choice && choice.lastId !== id) {
        choice.lastId = id;
        if (choice.action !== 'replace' || next.canReplace) return resolve(choice.action);
      }
      pending.current.set(id, (action, all) => {
        if (all && batchId && action !== 'cancel') choices.current.set(batchId, { action, lastId: id });
        resolve(action);
      });
      setCollision(next);
    });

  const resolveCollision = (id: string, action: Action, all = false) => {
    const resolve = pending.current.get(id);
    if (!resolve) return;
    pending.current.delete(id);
    setCollision((current) => (current?.id === id ? null : current));
    resolve(action, all);
  };

  const finishBatch = (batchId: string) => choices.current.delete(batchId);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current.forEach((resolve) => resolve('cancel'));
      pending.current.clear();
      choices.current.clear();
    };
  }, []);

  return { collision, requestCollision, resolveCollision, finishBatch };
};
