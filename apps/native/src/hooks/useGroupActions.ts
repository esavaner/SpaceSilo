// import { Api } from '@/api/api';
// import { AddMemberDto, CreateGroupDto } from '@/api/generated';
import { toast } from '@repo/shared/native/toast';
import { useServerContext } from '@/providers/ServerProvider';
import { useModal } from '@repo/shared/native';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type AddGroupMemberRequest,
  type AddGroupMembersRequest,
  type CreateGroupRequest,
  type GroupResponse,
  type RemoveGroupMemberRequest,
  type GroupInviteResponse,
  type TransferGroupOwnershipRequest,
  type UpdateGroupRequest,
  type UpdateGroupMemberRequest,
} from '@repo/shared/common';
import { tApiErr } from '@/i18n/translate';

type GroupMutationBase = {
  id: string;
  serverId?: string;
};

type AddMemberMutation = GroupMutationBase & AddGroupMemberRequest;
type AddMembersMutation = GroupMutationBase & AddGroupMembersRequest;
type RemoveGroupMutation = GroupMutationBase;
type RemoveMemberMutation = GroupMutationBase & RemoveGroupMemberRequest;
type UpdateGroupMutation = GroupMutationBase & UpdateGroupRequest;
type UpdateMemberMutation = GroupMutationBase & UpdateGroupMemberRequest;
type InviteMutationBase = {
  inviteId: string;
  serverId?: string;
};
type LeaveGroupMutation = GroupMutationBase;
type TransferOwnershipMutation = GroupMutationBase & TransferGroupOwnershipRequest;

export const useGroupActions = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const { allServers, servers } = useServerContext();

  const getServerClient = (serverId: string) => {
    const server = allServers.find((item) => item.id === serverId);
    if (!server) {
      throw new Error(t('common.messages.serverConnectionErr.NotFound', { serverId }));
    }
    return server.client;
  };

  const getDefaultServerClient = () => {
    const server = servers[0] ?? allServers[0];
    if (!server) {
      throw new Error(t('common.messages.noActiveServers'));
    }
    return server.client;
  };

  const resolveGroupClient = async ({ id, serverId }: GroupMutationBase) => {
    if (serverId) {
      return getServerClient(serverId);
    }

    for (const server of servers) {
      try {
        await server.client.groups.findOne(id);
        return server.client;
      } catch {
        continue;
      }
    }

    throw new Error(t('api.groups.Err.NotFound'));
  };

  const resolveInviteClient = async ({ inviteId, serverId }: InviteMutationBase) => {
    if (serverId) {
      return getServerClient(serverId);
    }

    for (const server of servers) {
      try {
        const invites = await server.client.groups.findInvites();
        if (invites.some((invite) => invite.id === inviteId)) {
          return server.client;
        }
      } catch {
        continue;
      }
    }

    throw new Error(t('api.groups.inviteErr.NotFound'));
  };

  const invalidateMembershipQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['groupInvites'] });
    queryClient.invalidateQueries({ queryKey: ['groups'] });
    queryClient.invalidateQueries({ queryKey: ['files'] });
    queryClient.invalidateQueries({ queryKey: ['notes'] });
    queryClient.invalidateQueries({ queryKey: ['gallery'] });
    queryClient.invalidateQueries({ queryKey: ['albums'] });
  };

  const success = (message: string) => {
    closeModal();
    toast.success(message);
    invalidateMembershipQueries();
  };

  const { mutate: addMember, isPending: isAddingMember } = useMutation<GroupResponse, Error, AddMemberMutation>({
    mutationKey: ['addMember'],
    mutationFn: async ({ id, serverId, ...dto }) => {
      const client = await resolveGroupClient({ id, serverId });
      return client.groups.addMember(id, dto);
    },
    onSuccess: () => success(t('groups.toasts.addMemberSuccess')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'groups.errors.addMember'));
    },
  });

  const { mutate: addMembers, isPending: isAddingMembers } = useMutation<GroupResponse, Error, AddMembersMutation>({
    mutationKey: ['addMembers'],
    mutationFn: async ({ id, serverId, ...dto }) => {
      const client = await resolveGroupClient({ id, serverId });
      return client.groups.addMembers(id, dto);
    },
    onSuccess: () => success(t('groups.toasts.addMembersSuccess')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'groups.errors.addMembers'));
    },
  });

  const { mutate: createGroup, isPending: isCreatingGroup } = useMutation<GroupResponse, Error, CreateGroupRequest>({
    mutationKey: ['createGroup'],
    mutationFn: async (data) => {
      const client = getDefaultServerClient();
      return client.groups.create(data);
    },
    onSuccess: (_, { name }) => success(t('groups.toasts.createSuccess', { name })),
    onError: (error, { name }) => {
      const message = tApiErr(t, error);
      toast.error(message === t('common.messages.genericError') ? t('groups.errors.create', { name }) : message);
    },
  });

  const { mutate: removeGroup, isPending: isRemovingGroup } = useMutation<GroupResponse, Error, RemoveGroupMutation>({
    mutationKey: ['removeGroup'],
    mutationFn: async ({ id, serverId }) => {
      const client = await resolveGroupClient({ id, serverId });
      return client.groups.remove(id);
    },
    onSuccess: () => success(t('groups.toasts.removeSuccess')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'groups.errors.remove'));
    },
  });

  const { mutate: updateGroup, isPending: isUpdatingGroup } = useMutation<GroupResponse, Error, UpdateGroupMutation>({
    mutationKey: ['updateGroup'],
    mutationFn: async ({ id, serverId, ...dto }) => {
      const client = await resolveGroupClient({ id, serverId });
      return client.groups.update(id, dto);
    },
    onSuccess: () => success(t('groups.toasts.updateSuccess')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'groups.errors.update'));
    },
  });

  const { mutate: removeMember, isPending: isRemovingMember } = useMutation<GroupResponse, Error, RemoveMemberMutation>(
    {
      mutationKey: ['removeMember'],
      mutationFn: async ({ id, serverId, ...dto }) => {
        const client = await resolveGroupClient({ id, serverId });
        return client.groups.removeMember(id, dto);
      },
      onSuccess: () => success(t('groups.toasts.removeMemberSuccess')),
      onError: (error) => {
        toast.error(tApiErr(t, error, 'groups.errors.removeMember'));
      },
    }
  );

  const { mutate: updateMember, isPending: isUpdatingMember } = useMutation<GroupResponse, Error, UpdateMemberMutation>(
    {
      mutationKey: ['updateMember'],
      mutationFn: async ({ id, serverId, ...dto }) => {
        const client = await resolveGroupClient({ id, serverId });
        return client.groups.updateMember(id, dto);
      },
      onSuccess: () => success(t('groups.toasts.updateMemberSuccess')),
      onError: (error) => {
        toast.error(tApiErr(t, error, 'groups.errors.updateMember'));
      },
    }
  );

  const { mutate: acceptInvite, isPending: isAcceptingInvite } = useMutation<
    GroupInviteResponse,
    Error,
    InviteMutationBase
  >({
    mutationKey: ['acceptGroupInvite'],
    mutationFn: async ({ inviteId, serverId }) => {
      const client = await resolveInviteClient({ inviteId, serverId });
      return client.groups.acceptInvite(inviteId);
    },
    onSuccess: () => success(t('groups.invites.toasts.acceptSuccess')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'groups.invites.errors.accept'));
    },
  });

  const { mutate: declineInvite, isPending: isDecliningInvite } = useMutation<
    GroupInviteResponse,
    Error,
    InviteMutationBase
  >({
    mutationKey: ['declineGroupInvite'],
    mutationFn: async ({ inviteId, serverId }) => {
      const client = await resolveInviteClient({ inviteId, serverId });
      return client.groups.declineInvite(inviteId);
    },
    onSuccess: () => success(t('groups.invites.toasts.declineSuccess')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'groups.invites.errors.decline'));
    },
  });

  const { mutate: leaveGroup, isPending: isLeavingGroup } = useMutation<GroupResponse, Error, LeaveGroupMutation>({
    mutationKey: ['leaveGroup'],
    mutationFn: async ({ id, serverId }) => {
      const client = await resolveGroupClient({ id, serverId });
      return client.groups.leave(id);
    },
    onSuccess: () => success(t('groups.toasts.leaveSuccess')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'groups.errors.leave'));
    },
  });

  const { mutate: transferOwnership, isPending: isTransferringOwnership } = useMutation<
    GroupResponse,
    Error,
    TransferOwnershipMutation
  >({
    mutationKey: ['transferGroupOwnership'],
    mutationFn: async ({ id, serverId, ...dto }) => {
      const client = await resolveGroupClient({ id, serverId });
      return client.groups.transferOwnership(id, dto);
    },
    onSuccess: () => success(t('groups.toasts.transferOwnershipSuccess')),
    onError: (error) => {
      toast.error(tApiErr(t, error, 'groups.errors.transferOwnership'));
    },
  });

  return {
    addMember,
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
      isAddingMember ||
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
