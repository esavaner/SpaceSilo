import { toast } from '@/lib/toast';
import { useServerClient } from '@/hooks/useServerQueries';
import { useModal } from '@repo/shared/native';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type AddShelfMembersRequest,
  type CreateShelfRequest,
  type ShelfResponse,
  type ShelfUserRequest,
  type UpdateShelfRequest,
  type ShelfMemberRequest,
} from '@repo/shared/common';
import { tApiErr } from '@/i18n/translate';

type ShelfTarget = { id: string; serverId: string };
type InviteTarget = ShelfTarget & { action: 'accept' | 'decline'; description: string };

export const useShelfActions = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const getServerClient = useServerClient();

  const success = (
    event: 'shelfSaved' | 'shelfAccessChanged' | 'invitationSent' | 'invitationAnswered',
    message: string,
    description?: string
  ) => {
    closeModal();
    toast.success(event, message, { description });
    for (const resource of ['shelfInvites', 'shelves', 'shares', 'files', 'trash', 'notes', 'gallery', 'albums']) {
      queryClient.invalidateQueries({ queryKey: [resource] });
    }
  };

  const { mutate: createShelf, isPending: isCreatingShelf } = useMutation({
    mutationFn: ({ serverId, ...data }: CreateShelfRequest & { serverId: string }) =>
      getServerClient(serverId).shelves.create(data),
    onSuccess: (_, { name }) => success('shelfSaved', t('shelves.created', { name })),
    onError: (error, { name }) => {
      const message = tApiErr(t, error);
      toast.error('shelfSaveFailed', message === t('genericError') ? t('shelves.createFailed', { name }) : message);
    },
  });

  const invite = useMutation({
    mutationFn: ({ id, serverId, action }: InviteTarget) =>
      getServerClient(serverId).shelves.respondToInvite(id, action),
    onSuccess: (_, { action, description }) =>
      success('invitationAnswered', t(action === 'accept' ? 'invites.accepted' : 'invites.declined'), description),
    onSettled: (_, error, { serverId }) => {
      void queryClient.invalidateQueries({ queryKey: ['notifications', serverId] });
      if (error) void queryClient.invalidateQueries({ queryKey: ['shelfInvites', serverId] });
    },
    onError: (error, { action, description }) => {
      toast.error(
        'invitationFailed',
        tApiErr(t, error, action === 'accept' ? 'invites.acceptFailed' : 'invites.declineFailed'),
        {
          description,
        }
      );
    },
  });

  type Change = { run: () => Promise<ShelfResponse>; successKey: string; errorKey: string };
  const change = useMutation({
    mutationFn: ({ run }: Change) => run(),
    onSuccess: (_, { successKey }) =>
      success(
        successKey === 'invites.sent'
          ? 'invitationSent'
          : successKey === 'shelves.updated'
            ? 'shelfSaved'
            : 'shelfAccessChanged',
        t(successKey)
      ),
    onError: (error, { errorKey }) => {
      toast.error(
        errorKey === 'invites.sendFailed' ? 'invitationFailed' : 'shelfSaveFailed',
        tApiErr(t, error, errorKey)
      );
    },
  });
  const submit = (run: Change['run'], successKey: string, errorKey: string, options?: { onSuccess?: () => void }) =>
    change.mutate({ run, successKey, errorKey }, options);
  const shelves = (serverId: string) => getServerClient(serverId).shelves;

  return {
    createShelf,
    invite,
    isPending: isCreatingShelf || change.isPending || invite.isPending,
    addMembers: ({ id, serverId, ...dto }: ShelfTarget & AddShelfMembersRequest) =>
      submit(() => shelves(serverId).addMembers(id, dto), 'invites.sent', 'invites.sendFailed'),
    updateShelf: ({ id, serverId, ...dto }: ShelfTarget & UpdateShelfRequest) =>
      submit(() => shelves(serverId).update(id, dto), 'shelves.updated', 'shelves.updateFailed'),
    removeMember: ({ id, serverId, ...dto }: ShelfTarget & ShelfUserRequest) =>
      submit(() => shelves(serverId).removeMember(id, dto), 'shelves.memberRemoved', 'shelves.memberRemoveFailed'),
    updateMember: ({ id, serverId, ...dto }: ShelfTarget & ShelfMemberRequest) =>
      submit(() => shelves(serverId).updateMember(id, dto), 'shelves.memberUpdated', 'shelves.memberUpdateFailed'),
    transferOwnership: ({ id, serverId, ...dto }: ShelfTarget & ShelfUserRequest) =>
      submit(() => shelves(serverId).transferOwnership(id, dto), 'shelves.transferred', 'shelves.transferFailed'),
    leaveShelf: ({ id, serverId }: ShelfTarget, options?: { onSuccess?: () => void }) =>
      submit(() => shelves(serverId).leave(id), 'shelves.left', 'shelves.leaveFailed', options),
    removeShelf: ({ id, serverId }: ShelfTarget, options?: { onSuccess?: () => void }) =>
      submit(() => shelves(serverId).remove(id), 'shelves.removed', 'shelves.removeFailed', options),
  };
};
