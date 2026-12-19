import { toast } from '@repo/shared/native/toast';
import { useServerClient } from '@/hooks/useServerQueries';
import { useModal } from '@repo/shared/native';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type AddGroupMembersRequest,
  type CreateGroupRequest,
  type RemoveGroupMemberRequest,
  type TransferGroupOwnershipRequest,
  type UpdateGroupRequest,
  type UpdateGroupMemberRequest,
} from '@repo/shared/common';
import { tApiErr } from '@/i18n/translate';

type GroupTarget = { id: string; serverId: string };
type InviteTarget = GroupTarget & { action: 'accept' | 'decline'; description: string };

export const useGroupActions = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const getServerClient = useServerClient();

  const success = (message: string, description?: string) => {
    closeModal();
    toast.success(message, { description });
    for (const resource of ['groupInvites', 'groups', 'shares', 'files', 'trash', 'notes', 'gallery', 'albums']) {
      queryClient.invalidateQueries({ queryKey: [resource] });
    }
  };

  const feedback = (successKey: string, errorKey: string) => ({
    onSuccess: () => success(t(successKey)),
    onError: (error: Error) => {
      toast.error(tApiErr(t, error, errorKey));
    },
  });

  const { mutate: addMembers, isPending: isAddingMembers } = useMutation({
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & AddGroupMembersRequest) =>
      getServerClient(serverId).groups.addMembers(id, dto),
    ...feedback('invites.sent', 'invites.sendFailed'),
  });

  const { mutate: createGroup, isPending: isCreatingGroup } = useMutation({
    mutationFn: ({ serverId, ...data }: CreateGroupRequest & { serverId: string }) =>
      getServerClient(serverId).groups.create(data),
    onSuccess: (_, { name }) => success(t('groups.created', { name })),
    onError: (error, { name }) => {
      const message = tApiErr(t, error);
      toast.error(message === t('genericError') ? t('groups.createFailed', { name }) : message);
    },
  });

  const { mutate: removeGroup, isPending: isRemovingGroup } = useMutation({
    mutationFn: ({ id, serverId }: GroupTarget) => getServerClient(serverId).groups.remove(id),
    ...feedback('groups.removed', 'groups.removeFailed'),
  });

  const { mutate: updateGroup, isPending: isUpdatingGroup } = useMutation({
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & UpdateGroupRequest) =>
      getServerClient(serverId).groups.update(id, dto),
    ...feedback('groups.updated', 'groups.updateFailed'),
  });

  const { mutate: removeMember, isPending: isRemovingMember } = useMutation({
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & RemoveGroupMemberRequest) =>
      getServerClient(serverId).groups.removeMember(id, dto),
    ...feedback('groups.memberRemoved', 'groups.memberRemoveFailed'),
  });

  const { mutate: updateMember, isPending: isUpdatingMember } = useMutation({
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & UpdateGroupMemberRequest) =>
      getServerClient(serverId).groups.updateMember(id, dto),
    ...feedback('groups.memberUpdated', 'groups.memberUpdateFailed'),
  });

  const invite = useMutation({
    mutationFn: ({ id, serverId, action }: InviteTarget) =>
      getServerClient(serverId).groups.respondToInvite(id, action),
    onSuccess: (_, { action, description }) =>
      success(t(action === 'accept' ? 'invites.accepted' : 'invites.declined'), description),
    onSettled: (_, error, { serverId }) => {
      void queryClient.invalidateQueries({ queryKey: ['notifications', serverId] });
      if (error) void queryClient.invalidateQueries({ queryKey: ['groupInvites', serverId] });
    },
    onError: (error, { action, description }) => {
      toast.error(tApiErr(t, error, action === 'accept' ? 'invites.acceptFailed' : 'invites.declineFailed'), {
        description,
      });
    },
  });

  const { mutate: leaveGroup, isPending: isLeavingGroup } = useMutation({
    mutationFn: ({ id, serverId }: GroupTarget) => getServerClient(serverId).groups.leave(id),
    ...feedback('groups.left', 'groups.leaveFailed'),
  });

  const { mutate: transferOwnership, isPending: isTransferringOwnership } = useMutation({
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & TransferGroupOwnershipRequest) =>
      getServerClient(serverId).groups.transferOwnership(id, dto),
    ...feedback('groups.transferred', 'groups.transferFailed'),
  });

  return {
    addMembers,
    createGroup,
    removeGroup,
    removeMember,
    updateGroup,
    updateMember,
    invite,
    leaveGroup,
    transferOwnership,
    isPending:
      isAddingMembers ||
      isCreatingGroup ||
      isRemovingGroup ||
      isRemovingMember ||
      isUpdatingGroup ||
      isUpdatingMember ||
      invite.isPending ||
      isLeavingGroup ||
      isTransferringOwnership,
  };
};
