import { tApiErr } from '@/i18n/translate';
import { useValidators } from '@/hooks/useValidators';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { BaseLayout, BaseLayoutHeading, BaseLayoutHeadingRow } from '@/components/base-layout';
import { yupResolver } from '@hookform/resolvers/yup';
import {
  Avatar,
  Button,
  EmptyState,
  Input,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  SetPasswordInput,
  Text,
  defaultPasswordRequirements,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { type PersonalGroupDeleteAction, type UpdateUserRequest, type UserResponse } from '@repo/shared/common';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import * as yup from 'yup';

type ManagedRole = 'admin' | 'user';
type CreateUserForm = {
  email: string;
  name: string;
  password: string;
  role: ManagedRole;
};

const Header = styled.View`
  gap: ${theme.spacing[200]};
`;

const Users = styled.View`
  gap: ${theme.spacing[300]};
`;

const UserCard = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.medium};
`;

const UserHeader = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
`;

const UserDetails = styled.View`
  flex: 1;
  min-width: 0;
  gap: ${theme.spacing[100]};
`;

const UserControls = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: ${theme.spacing[200]};
`;

const RoleControl = styled.View`
  min-width: 150px;
  flex: 1;
  max-width: 220px;
`;

const HeaderActions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
`;

const DeleteChoices = styled.View`
  gap: ${theme.spacing[200]};
`;

const CreateUserModal = ({ server, onCreated }: { server: ServerConnectionWithClient; onCreated: () => void }) => {
  const { t } = useTranslation();
  const validators = useValidators();
  const { closeModal } = useModal();
  const canAssignRole = server.client.account?.role === 'owner';
  const schema = yup.object({
    email: validators.email,
    name: yup.string().trim().defined(),
    password: validators.password,
    role: yup.mixed<ManagedRole>().oneOf(['admin', 'user']).required(),
  }) satisfies yup.ObjectSchema<CreateUserForm>;
  const {
    control,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<CreateUserForm>({
    resolver: yupResolver(schema),
    defaultValues: { email: '', name: '', password: '', role: 'user' },
  });
  const password = watch('password');
  const passwordRequirements = useMemo(
    () =>
      defaultPasswordRequirements.map((requirement) => ({
        ...requirement,
        label: t(`connections.details.profile.password.requirements.${requirement.id}`),
        errorMessage: t(`connections.details.profile.password.requirements.${requirement.id}`),
      })),
    [t]
  );
  const passwordError = passwordRequirements.find((requirement) => !requirement.validate(password))?.errorMessage;
  const roleOptions = [
    { label: t('connections.details.users.roles.user'), value: 'user' },
    { label: t('connections.details.users.roles.admin'), value: 'admin' },
  ];
  const { mutate: create, isPending } = useMutation({
    mutationFn: (values: CreateUserForm) =>
      server.client.users.create({
        email: values.email.trim(),
        name: values.name.trim() || undefined,
        password: values.password,
        ...(canAssignRole ? { role: values.role } : {}),
      }),
    onSuccess: () => {
      closeModal();
      toast.success(t('connections.details.users.created'));
      onCreated();
    },
    onError: (error) => toast.error(tApiErr(t, error, 'connections.details.users.createFailed')),
  });

  return (
    <Modal
      closeLabel={t('common.actions.close')}
      accessibilityLabel={t('connections.details.users.create.title')}
      disableClickOutside={isPending}
    >
      <ModalTitle>{t('connections.details.users.create.title')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('connections.details.users.create.description')}</Text.S>
      <Controller
        control={control}
        name="email"
        render={({ field }) => (
          <Input
            label={t('inputs.email')}
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            error={errors.email?.message}
          />
        )}
      />
      <Controller
        control={control}
        name="name"
        render={({ field }) => (
          <Input
            label={t('connections.details.users.create.name')}
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
          />
        )}
      />
      <Controller
        control={control}
        name="password"
        render={({ field }) => (
          <SetPasswordInput
            label={t('connections.details.users.create.password')}
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            error={field.value ? passwordError : errors.password?.message}
            requirements={passwordRequirements}
            requirementsLabel={t('connections.details.profile.password.requirementsLabel')}
            showPasswordLabel={t('connections.details.profile.password.show')}
            hidePasswordLabel={t('connections.details.profile.password.hide')}
          />
        )}
      />
      {canAssignRole && (
        <Controller
          control={control}
          name="role"
          render={({ field }) => (
            <Select
              label={t('connections.details.users.create.role')}
              value={field.value}
              options={roleOptions}
              onValueChange={(value) => field.onChange(value as ManagedRole)}
              closeLabel={t('common.actions.close')}
            />
          )}
        />
      )}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          onPress={handleSubmit((values) => create(values))}
          loading={isPending}
          disabled={isPending || !!passwordError}
        >
          {t('common.actions.create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

const DeleteUserModal = ({
  server,
  user,
  onDeleted,
}: {
  server: ServerConnectionWithClient;
  user: UserResponse;
  onDeleted: () => void;
}) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const [personalGroupAction, setPersonalGroupAction] = useState<PersonalGroupDeleteAction>('transfer');
  const { mutate: remove, isPending } = useMutation({
    mutationFn: () => server.client.users.remove(user.id, { personalGroupAction }),
    onSuccess: () => {
      closeModal();
      toast.success(t('connections.details.users.deleted'));
      onDeleted();
    },
    onError: (error) => toast.error(tApiErr(t, error, 'connections.details.users.deleteFailed')),
  });
  const actionOptions = [
    { label: t('connections.details.users.delete.transfer'), value: 'transfer' },
    { label: t('connections.details.users.delete.removeData'), value: 'delete' },
  ];

  return (
    <Modal
      closeLabel={t('common.actions.close')}
      accessibilityLabel={t('connections.details.users.delete.title')}
      disableClickOutside={isPending}
    >
      <ModalTitle>{t('connections.details.users.delete.title')}</ModalTitle>
      <Text.S>{t('connections.details.users.delete.description', { name: user.name || user.email })}</Text.S>
      <DeleteChoices>
        <Select
          label={t('connections.details.users.delete.dataAction')}
          value={personalGroupAction}
          options={actionOptions}
          onValueChange={(value) => setPersonalGroupAction(value as PersonalGroupDeleteAction)}
          closeLabel={t('common.actions.close')}
        />
        <Text.S color={theme.colors.text.secondary}>
          {t(
            personalGroupAction === 'transfer'
              ? 'connections.details.users.delete.transferHelp'
              : 'connections.details.users.delete.removeDataHelp'
          )}
        </Text.S>
      </DeleteChoices>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button variant="destructive" onPress={() => remove()} loading={isPending}>
          {t('connections.details.users.delete.action')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

export function ServerUsers({ server }: { server: ServerConnectionWithClient }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const { openModal } = useModal();
  const accountRole = server.client.account?.role;
  const canManage = server.client.status === 'logged_in' && (accountRole === 'owner' || accountRole === 'admin');
  const usersQueryKey = ['users', server.id];
  const {
    data: users = [],
    isPending,
    isError,
  } = useQuery({
    queryKey: usersQueryKey,
    queryFn: () => server.client.users.findAll(),
    enabled: canManage,
  });
  const { mutate: updateUser, isPending: isUpdating } = useMutation({
    mutationFn: ({ id, dto }: { id: string; dto: UpdateUserRequest; successKey: string }) =>
      server.client.users.update(id, dto),
    onSuccess: (updated, variables) => {
      queryClient.setQueryData<UserResponse[]>(usersQueryKey, (current) =>
        current?.map((user) => (user.id === updated.id ? updated : user))
      );
      toast.success(t(variables.successKey));
    },
    onError: (error) => toast.error(tApiErr(t, error, 'connections.details.users.updateFailed')),
  });
  const refreshUsers = () => void queryClient.invalidateQueries({ queryKey: usersQueryKey });

  if (!canManage) {
    return <Text.S color={theme.colors.text.secondary}>{t('connections.details.users.accessDenied')}</Text.S>;
  }

  const isOwner = accountRole === 'owner';
  const roleOptions = [
    { label: t('connections.details.users.roles.user'), value: 'user' },
    { label: t('connections.details.users.roles.admin'), value: 'admin' },
  ];

  return (
    <>
      <Text.S color={theme.colors.text.secondary}>{t('connections.details.users.description')}</Text.S>
      <HeaderActions>
        <Button onPress={() => openModal(<CreateUserModal server={server} onCreated={refreshUsers} />)}>
          {t('connections.details.users.create.action')}
        </Button>
      </HeaderActions>

      {isPending ? (
        <Text.S color={theme.colors.text.secondary}>{t('common.status.loading')}</Text.S>
      ) : isError ? (
        <Text.S color={theme.colors.text.secondary}>{t('connections.details.users.loadFailed')}</Text.S>
      ) : users.length === 0 ? (
        <EmptyState
          description={
            <Text.S center color={theme.colors.text.secondary}>
              {t('connections.details.users.empty')}
            </Text.S>
          }
        />
      ) : (
        <Users>
          {users.map((user) => {
            const isSelf = user.id === server.client.account?.id;
            const canManageUser = !isSelf && user.role !== 'owner' && (isOwner || user.role === 'user');
            const isDisabled = !!user.disabledAt;
            const displayName = user.name || user.email;
            const roleLabel = t(`connections.details.users.roles.${user.role}`);
            const stateLabel = t(
              isDisabled ? 'connections.details.users.states.disabled' : 'connections.details.users.states.active'
            );

            return (
              <UserCard key={user.id}>
                <UserHeader>
                  <Avatar alt={displayName} color={user.color ?? colors.primary.default} size="md" />
                  <UserDetails>
                    <Text.M weight={600}>{displayName}</Text.M>
                    <Text.S color={theme.colors.text.secondary}>
                      {t('connections.details.users.summary', {
                        email: user.email,
                        role: roleLabel,
                        state: stateLabel,
                      })}
                    </Text.S>
                  </UserDetails>
                </UserHeader>
                {canManageUser && (
                  <UserControls>
                    {isOwner && (
                      <RoleControl>
                        <Select
                          label={t('connections.details.users.role')}
                          hideLabel
                          value={user.role}
                          options={roleOptions}
                          onValueChange={(value) =>
                            updateUser({
                              id: user.id,
                              dto: { role: value as ManagedRole },
                              successKey: 'connections.details.users.updated',
                            })
                          }
                          disabled={isUpdating}
                          closeLabel={t('common.actions.close')}
                        />
                      </RoleControl>
                    )}
                    <Button
                      variant="secondary"
                      size="small"
                      disabled={isUpdating}
                      onPress={() =>
                        updateUser({
                          id: user.id,
                          dto: { disabled: !isDisabled },
                          successKey: isDisabled
                            ? 'connections.details.users.enabled'
                            : 'connections.details.users.disabled',
                        })
                      }
                    >
                      {t(isDisabled ? 'common.actions.enable' : 'common.actions.disable')}
                    </Button>
                    <Button
                      variant="destructive"
                      size="small"
                      disabled={isUpdating}
                      onPress={() =>
                        openModal(<DeleteUserModal server={server} user={user} onDeleted={refreshUsers} />)
                      }
                    >
                      {t('common.actions.remove')}
                    </Button>
                  </UserControls>
                )}
              </UserCard>
            );
          })}
        </Users>
      )}
    </>
  );
}

export default function ServerUsersPage() {
  const { t } = useTranslation();
  const { allServers } = useServerContext();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const server = allServers.find((item) => item.id === serverId);
  const backToConnection = () =>
    router.replace({ pathname: '/connections/[serverId]', params: { serverId: String(serverId) } });
  const pageHeader = (title: string, subtitle?: string) => (
    <Header>
      <Button variant="tertiary" size="small" onPress={backToConnection}>
        {t('connections.details.users.back')}
      </Button>
      <BaseLayoutHeadingRow>
        <BaseLayoutHeading>
          <Text.H1>{title}</Text.H1>
          {subtitle && <Text.M color={theme.colors.text.secondary}>{subtitle}</Text.M>}
        </BaseLayoutHeading>
      </BaseLayoutHeadingRow>
    </Header>
  );

  if (!server) {
    return (
      <BaseLayout header={pageHeader(t('connections.details.messages.Err.NotFound'))}>
        <Text.S color={theme.colors.text.secondary}>{t('connections.details.messages.Err.NotFound')}</Text.S>
      </BaseLayout>
    );
  }

  return (
    <BaseLayout
      header={pageHeader(
        t('connections.details.users.title'),
        t('connections.details.users.serverDescription', { server: server.label })
      )}
    >
      <ServerUsers server={server} />
    </BaseLayout>
  );
}
