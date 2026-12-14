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
import { tApiErr } from '@/i18n/translate';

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
    for (const resource of ['groupInvites', 'groups', 'files', 'notes', 'gallery', 'albums']) {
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
    ...feedback('groups.toasts.addMembersSuccess', 'errors.groupsAddMembers'),
  });

  const { mutate: createGroup, isPending: isCreatingGroup } = useMutation({
    mutationKey: ['createGroup'],
    mutationFn: async (data: CreateGroupRequest) => {
      const server = servers[0] ?? allServers[0];
      if (!server) throw new Error(t('noActiveServerConnections'));
      return server.client.groups.create(data);
    },
    onSuccess: (_, { name }) => success(t('groups.toasts.createSuccess', { name })),
    onError: (error, { name }) => {
      const message = tApiErr(t, error);
      toast.error(message === t('genericError') ? t('errors.groupsCreate', { name }) : message);
    },
  });

  const { mutate: removeGroup, isPending: isRemovingGroup } = useMutation({
    mutationKey: ['removeGroup'],
    mutationFn: ({ id, serverId }: GroupTarget) => getServerClient(serverId).groups.remove(id),
    ...feedback('groups.toasts.removeSuccess', 'errors.groupsRemove'),
  });

  const { mutate: updateGroup, isPending: isUpdatingGroup } = useMutation({
    mutationKey: ['updateGroup'],
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & UpdateGroupRequest) =>
      getServerClient(serverId).groups.update(id, dto),
    ...feedback('groups.toasts.updateSuccess', 'errors.groupsUpdate'),
  });

  const { mutate: removeMember, isPending: isRemovingMember } = useMutation({
    mutationKey: ['removeMember'],
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & RemoveGroupMemberRequest) =>
      getServerClient(serverId).groups.removeMember(id, dto),
    ...feedback('groups.toasts.removeMemberSuccess', 'errors.groupsRemoveMember'),
  });

  const { mutate: updateMember, isPending: isUpdatingMember } = useMutation({
    mutationKey: ['updateMember'],
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & UpdateGroupMemberRequest) =>
      getServerClient(serverId).groups.updateMember(id, dto),
    ...feedback('groups.toasts.updateMemberSuccess', 'errors.groupsUpdateMember'),
  });

  const { mutate: acceptInvite, isPending: isAcceptingInvite } = useMutation({
    mutationKey: ['acceptGroupInvite'],
    mutationFn: ({ inviteId, serverId }: InviteTarget) => getServerClient(serverId).groups.acceptInvite(inviteId),
    ...feedback('groups.invites.toasts.acceptSuccess', 'errors.groupsInvitesAccept'),
  });

  const { mutate: declineInvite, isPending: isDecliningInvite } = useMutation({
    mutationKey: ['declineGroupInvite'],
    mutationFn: ({ inviteId, serverId }: InviteTarget) => getServerClient(serverId).groups.declineInvite(inviteId),
    ...feedback('groups.invites.toasts.declineSuccess', 'errors.groupsInvitesDecline'),
  });

  const { mutate: leaveGroup, isPending: isLeavingGroup } = useMutation({
    mutationKey: ['leaveGroup'],
    mutationFn: ({ id, serverId }: GroupTarget) => getServerClient(serverId).groups.leave(id),
    ...feedback('groups.toasts.leaveSuccess', 'errors.groupsLeave'),
  });

  const { mutate: transferOwnership, isPending: isTransferringOwnership } = useMutation({
    mutationKey: ['transferGroupOwnership'],
    mutationFn: ({ id, serverId, ...dto }: GroupTarget & TransferGroupOwnershipRequest) =>
      getServerClient(serverId).groups.transferOwnership(id, dto),
    ...feedback('groups.toasts.transferOwnershipSuccess', 'errors.groupsTransferOwnership'),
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
