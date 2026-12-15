import { toast } from '@repo/shared/native/toast';
import { useServerClient } from '@/hooks/useServerQueries';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type CreateNoteRequest, type NoteResponse, type UpdateNoteRequest } from '@repo/shared/common';
import { useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';

type NoteMutationBase = {
  serverId: string;
};

type CreateNoteMutation = NoteMutationBase & CreateNoteRequest;
type UpdateNoteMutation = NoteMutationBase & UpdateNoteRequest & { id: string; quiet?: boolean };
type RemoveNoteMutation = NoteMutationBase & { id: string };

export const useNoteActions = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const getServerClient = useServerClient();

  const success = (message: string, quiet = false) => {
    if (!quiet) {
      closeModal();
      toast.success(message);
    }
    queryClient.invalidateQueries({ queryKey: ['notes'] });
  };

  const { mutate: createNote, isPending: isCreatingNote } = useMutation<NoteResponse, Error, CreateNoteMutation>({
    mutationKey: ['createNote'],
    mutationFn: async ({ serverId, ...dto }) => getServerClient(serverId).notes.create(dto),
    onSuccess: () => success(t('notes.created')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'notes.createFailed'));
    },
  });

  const { mutate: updateNote, isPending: isUpdatingNote } = useMutation<NoteResponse, Error, UpdateNoteMutation>({
    mutationKey: ['updateNote'],
    mutationFn: async ({ id, serverId, quiet: _quiet, ...dto }) => getServerClient(serverId).notes.update(id, dto),
    onSuccess: (_note, variables) => success(t('notes.updated'), variables.quiet),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'notes.updateFailed'));
    },
  });

  const { mutate: removeNote, isPending: isRemovingNote } = useMutation<NoteResponse, Error, RemoveNoteMutation>({
    mutationKey: ['removeNote'],
    mutationFn: async ({ id, serverId }) => getServerClient(serverId).notes.remove(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trash'] });
      success(t('notes.deleted'));
    },
    onError: (error) => {
      toast.error(tApiErr(t, error, 'notes.deleteFailed'));
    },
  });

  return {
    createNote,
    updateNote,
    removeNote,
    isPending: isCreatingNote || isUpdatingNote || isRemovingNote,
  };
};
