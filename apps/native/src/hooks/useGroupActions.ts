import { toast } from '@/lib/toast';
import { useServerClient } from '@/hooks/useServerQueries';
import { useModal } from '@repo/shared/native';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type AddGroupMembersRequest,
  type CreateGroupRequest,
  type GroupResponse,
  type GroupUserRequest,
  type UpdateGroupRequest,
  type GroupMemberRequest,
} from '@repo/shared/common';
import { tApiErr } from '@/i18n/translate';

type GroupTarget = { id: string; serverId: string };
type InviteTarget = GroupTarget & { action: 'accept' | 'decline'; description: string };

export const useGroupActions = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const getServerClient = useServerClient();

  const success = (
    event: 'groupSaved' | 'groupAccessChanged' | 'invitationSent' | 'invitationAnswered',
    message: string,
    description?: string
  ) => {
    closeModal();
    toast.success(event, message, { description });
    for (const resource of ['groupInvites', 'groups', 'shares', 'files', 'trash', 'notes', 'gallery', 'albums']) {
      queryClient.invalidateQueries({ queryKey: [resource] });
    }
  };

  const { mutate: createGroup, isPending: isCreatingGroup } = useMutation({
    mutationFn: ({ serverId, ...data }: CreateGroupRequest & { serverId: string }) =>
      getServerClient(serverId).groups.create(data),
    onSuccess: (_, { name }) => success('groupSaved', t('groups.created', { name })),
    onError: (error, { name }) => {
      const message = tApiErr(t, error);
      toast.error('groupSaveFailed', message === t('genericError') ? t('groups.createFailed', { name }) : message);
    },
  });

  const invite = useMutation({
    mutationFn: ({ id, serverId, action }: InviteTarget) =>
      getServerClient(serverId).groups.respondToInvite(id, action),
    onSuccess: (_, { action, description }) =>
      success('invitationAnswered', t(action === 'accept' ? 'invites.accepted' : 'invites.declined'), description),
    onSettled: (_, error, { serverId }) => {
      void queryClient.invalidateQueries({ queryKey: ['notifications', serverId] });
      if (error) void queryClient.invalidateQueries({ queryKey: ['groupInvites', serverId] });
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

  type Change = { run: () => Promise<GroupResponse>; successKey: string; errorKey: string };
  const change = useMutation({
    mutationFn: ({ run }: Change) => run(),
    onSuccess: (_, { successKey }) =>
      success(
        successKey === 'invites.sent'
          ? 'invitationSent'
          : successKey === 'groups.updated'
            ? 'groupSaved'
            : 'groupAccessChanged',
        t(successKey)
      ),
    onError: (error, { errorKey }) => {
      toast.error(
        errorKey === 'invites.sendFailed' ? 'invitationFailed' : 'groupSaveFailed',
        tApiErr(t, error, errorKey)
      );
    },
  });
  const submit = (run: Change['run'], successKey: string, errorKey: string, options?: { onSuccess?: () => void }) =>
    change.mutate({ run, successKey, errorKey }, options);
  const groups = (serverId: string) => getServerClient(serverId).groups;

  return {
    createGroup,
    invite,
    isPending: isCreatingGroup || change.isPending || invite.isPending,
    addMembers: ({ id, serverId, ...dto }: GroupTarget & AddGroupMembersRequest) =>
      submit(() => groups(serverId).addMembers(id, dto), 'invites.sent', 'invites.sendFailed'),
    updateGroup: ({ id, serverId, ...dto }: GroupTarget & UpdateGroupRequest) =>
      submit(() => groups(serverId).update(id, dto), 'groups.updated', 'groups.updateFailed'),
    removeMember: ({ id, serverId, ...dto }: GroupTarget & GroupUserRequest) =>
      submit(() => groups(serverId).removeMember(id, dto), 'groups.memberRemoved', 'groups.memberRemoveFailed'),
    updateMember: ({ id, serverId, ...dto }: GroupTarget & GroupMemberRequest) =>
      submit(() => groups(serverId).updateMember(id, dto), 'groups.memberUpdated', 'groups.memberUpdateFailed'),
    transferOwnership: ({ id, serverId, ...dto }: GroupTarget & GroupUserRequest) =>
      submit(() => groups(serverId).transferOwnership(id, dto), 'groups.transferred', 'groups.transferFailed'),
    leaveGroup: ({ id, serverId }: GroupTarget, options?: { onSuccess?: () => void }) =>
      submit(() => groups(serverId).leave(id), 'groups.left', 'groups.leaveFailed', options),
    removeGroup: ({ id, serverId }: GroupTarget, options?: { onSuccess?: () => void }) =>
      submit(() => groups(serverId).remove(id), 'groups.removed', 'groups.removeFailed', options),
  };
};
