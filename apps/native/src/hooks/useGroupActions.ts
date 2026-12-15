import { toast } from '@repo/shared/native/toast';
import { useServerContext } from '@/providers/ServerProvider';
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
import { LocalMessageError, tApiErr } from '@/i18n/translate';

type GroupTarget = { id: string; serverId: string };
type InviteTarget = { inviteId: string; serverId: string };

export const useGroupActions = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const { allServers, servers } = useServerContext();
  const getServerClient = useServerClient();

  const success = (message: string) => {
    closeModal();
    toast.success(message);
    for (const resource of ['groupInvites', 'groups', 'files', 'trash', 'notes', 'gallery', 'albums']) {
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
    mutationKey: ['addMembers'],
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & AddGroupMembersRequest) =>
      getServerClient(serverId).groups.addMembers(id, dto),
    ...feedback('invites.sent', 'invites.sendFailed'),
  });

  const { mutate: createGroup, isPending: isCreatingGroup } = useMutation({
    mutationKey: ['createGroup'],
    mutationFn: async (data: CreateGroupRequest) => {
      const server = servers[0] ?? allServers[0];
      if (!server) throw new LocalMessageError('connections.empty');
      return server.client.groups.create(data);
    },
    onSuccess: (_, { name }) => success(t('groups.created', { name })),
    onError: (error, { name }) => {
      const message = tApiErr(t, error);
      toast.error(message === t('genericError') ? t('groups.createFailed', { name }) : message);
    },
  });

  const { mutate: removeGroup, isPending: isRemovingGroup } = useMutation({
    mutationKey: ['removeGroup'],
    mutationFn: ({ id, serverId }: GroupTarget) => getServerClient(serverId).groups.remove(id),
    ...feedback('groups.removed', 'groups.removeFailed'),
  });

  const { mutate: updateGroup, isPending: isUpdatingGroup } = useMutation({
    mutationKey: ['updateGroup'],
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & UpdateGroupRequest) =>
      getServerClient(serverId).groups.update(id, dto),
    ...feedback('groups.updated', 'groups.updateFailed'),
  });

  const { mutate: removeMember, isPending: isRemovingMember } = useMutation({
    mutationKey: ['removeMember'],
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & RemoveGroupMemberRequest) =>
      getServerClient(serverId).groups.removeMember(id, dto),
    ...feedback('groups.memberRemoved', 'groups.memberRemoveFailed'),
  });

  const { mutate: updateMember, isPending: isUpdatingMember } = useMutation({
    mutationKey: ['updateMember'],
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & UpdateGroupMemberRequest) =>
      getServerClient(serverId).groups.updateMember(id, dto),
    ...feedback('groups.memberUpdated', 'groups.memberUpdateFailed'),
  });

  const { mutate: acceptInvite, isPending: isAcceptingInvite } = useMutation({
    mutationKey: ['acceptGroupInvite'],
    mutationFn: ({ inviteId, serverId }: InviteTarget) => getServerClient(serverId).groups.acceptInvite(inviteId),
    ...feedback('invites.accepted', 'invites.acceptFailed'),
  });

  const { mutate: declineInvite, isPending: isDecliningInvite } = useMutation({
    mutationKey: ['declineGroupInvite'],
    mutationFn: ({ inviteId, serverId }: InviteTarget) => getServerClient(serverId).groups.declineInvite(inviteId),
    ...feedback('invites.declined', 'invites.declineFailed'),
  });

  const { mutate: leaveGroup, isPending: isLeavingGroup } = useMutation({
    mutationKey: ['leaveGroup'],
    mutationFn: ({ id, serverId }: GroupTarget) => getServerClient(serverId).groups.leave(id),
    ...feedback('groups.left', 'groups.leaveFailed'),
  });

  const { mutate: transferOwnership, isPending: isTransferringOwnership } = useMutation({
    mutationKey: ['transferGroupOwnership'],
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
    acceptInvite,
    declineInvite,
    leaveGroup,
    transferOwnership,
    isPending:
      isAddingMembers ||
      isCreatingGroup ||
      isRemovingGroup ||
      isRemovingMember ||
      isUpdatingGroup ||
      isUpdatingMember ||
      isAcceptingInvite ||
      isDecliningInvite ||
      isLeavingGroup ||
      isTransferringOwnership,
    isAcceptingInvite,
    isDecliningInvite,
    isLeavingGroup,
    isTransferringOwnership,
  };
};
