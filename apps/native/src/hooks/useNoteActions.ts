import { toast } from '@/lib/toast';
import { useServerClient } from '@/hooks/useServerQueries';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CreateNoteRequest, UpdateNoteRequest } from '@repo/shared/common';
import { useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';
import { invalidateTrash } from '@/utils/list-state';

type NoteChange = { serverId: string } & (
  | { action: 'create'; data: CreateNoteRequest }
  | { action: 'update'; id: string; data: UpdateNoteRequest; quiet?: boolean }
  | { action: 'delete'; id: string }
);

export const useNoteActions = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const getServerClient = useServerClient();

  return useMutation({
    mutationFn: (change: NoteChange) => {
      const notes = getServerClient(change.serverId).notes;
      switch (change.action) {
        case 'create':
          return notes.create(change.data);
        case 'update':
          return notes.update(change.id, change.data);
        case 'delete':
          return notes.remove(change.id);
      }
    },
    onSuccess: (_, change) => {
      const { action, serverId } = change;
      if (action === 'delete') void invalidateTrash(queryClient, { serverId, kind: 'note' });
      else void queryClient.invalidateQueries({ queryKey: ['notes', serverId] });
      if (action === 'update' && change.quiet) return;
      closeModal();
      const message = { create: 'notes.created', update: 'notes.updated', delete: 'notes.deleted' };
      toast.success('noteSaved', t(message[action]));
    },
    onError: (error, { action }) => toast.error('noteSaveFailed', tApiErr(t, error, `notes.${action}Failed`)),
  });
};
