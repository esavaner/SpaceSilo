import { toast } from '@/lib/toast';
import { useServerClient } from '@/hooks/useServerQueries';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CreateNoteRequest, type UpdateNoteRequest } from '@repo/shared/common';
import { useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';

type NoteTarget = { serverId: string; id: string };
type UpdateNoteMutation = NoteTarget & UpdateNoteRequest & { quiet?: boolean };

export const useNoteActions = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const getServerClient = useServerClient();

  const failure = (key: string) => (error: Error) => toast.error('noteSaveFailed', tApiErr(t, error, key));
  const success = (message: string, quiet = false) => {
    if (!quiet) {
      closeModal();
      toast.success('noteSaved', message);
    }
    queryClient.invalidateQueries({ queryKey: ['notes'] });
  };

  const { mutate: createNote, isPending: isCreatingNote } = useMutation({
    mutationFn: ({ serverId, ...dto }: CreateNoteRequest & { serverId: string }) =>
      getServerClient(serverId).notes.create(dto),
    onSuccess: () => success(t('notes.created')),
    onError: failure('notes.createFailed'),
  });

  const { mutate: updateNote, isPending: isUpdatingNote } = useMutation({
    mutationFn: ({ id, serverId, quiet: _quiet, ...dto }: UpdateNoteMutation) =>
      getServerClient(serverId).notes.update(id, dto),
    onSuccess: (_note, variables) => success(t('notes.updated'), variables.quiet),
    onError: failure('notes.updateFailed'),
  });

  const { mutate: removeNote, isPending: isRemovingNote } = useMutation({
    mutationFn: ({ id, serverId }: NoteTarget) => getServerClient(serverId).notes.remove(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trash'] });
      success(t('notes.deleted'));
    },
    onError: failure('notes.deleteFailed'),
  });

  return {
    createNote,
    updateNote,
    removeNote,
    isPending: isCreatingNote || isUpdatingNote || isRemovingNote,
  };
};
