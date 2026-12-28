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
type Change = {
  run: () => Promise<ShelfResponse>;
  successKey: string;
  errorKey: string;
  event?: 'shelfSaved' | 'invitationSent';
  name?: string;
};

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

  const invite = useMutation({
    mutationFn: ({ id, serverId, action }: InviteTarget) =>
      getServerClient(serverId).shelves.respondToInvite(id, action),
    onSuccess: (_, { action, description }) =>
      success('invitationAnswered', t(action === 'accept' ? 'invites.accepted' : 'invites.declined'), description),
    onSettled: (_, error, { serverId }) => {
      void queryClient.invalidateQueries({ queryKey: ['notifications', serverId] });
      if (error) void queryClient.invalidateQueries({ queryKey: ['shelfInvites', serverId] });
    },
    onError: (error, { action, description }) =>
      toast.error(
        'invitationFailed',
        tApiErr(t, error, action === 'accept' ? 'invites.acceptFailed' : 'invites.declineFailed'),
        { description }
      ),
  });

  const change = useMutation({
    mutationFn: ({ run }: Change) => run(),
    onSuccess: (_, { successKey, event, name }) => success(event ?? 'shelfAccessChanged', t(successKey, { name })),
    onError: (error, { errorKey, event, name }) =>
      toast.error(
        event === 'invitationSent' ? 'invitationFailed' : 'shelfSaveFailed',
        tApiErr(t, error, errorKey, { name })
      ),
  });
  const submit = (
    run: Change['run'],
    successKey: string,
    errorKey: string,
    { onSuccess, ...info }: Pick<Change, 'name' | 'event'> & { onSuccess?: () => void } = {}
  ) => change.mutate({ run, successKey, errorKey, ...info }, { onSuccess });
  const shelves = (serverId: string) => getServerClient(serverId).shelves;

  return {
    invite,
    isPending: change.isPending || invite.isPending,
    createShelf: ({ serverId, ...data }: CreateShelfRequest & { serverId: string }) =>
      submit(() => shelves(serverId).create(data), 'shelves.created', 'shelves.createFailed', {
        event: 'shelfSaved',
        name: data.name,
      }),
    addMembers: ({ id, serverId, ...dto }: ShelfTarget & AddShelfMembersRequest) =>
      submit(() => shelves(serverId).addMembers(id, dto), 'invites.sent', 'invites.sendFailed', {
        event: 'invitationSent',
      }),
    updateShelf: ({ id, serverId, ...dto }: ShelfTarget & UpdateShelfRequest) =>
      submit(() => shelves(serverId).update(id, dto), 'shelves.updated', 'shelves.updateFailed', {
        event: 'shelfSaved',
      }),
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
