import { ActionRow, CompactStack, Section } from './layout';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';
import { FormInput } from '@/components/FormInput';
import { tApiErr } from '@/i18n/translate';
import { useValidators } from '@/hooks/useValidators';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { getListState } from '@/utils/list-state';
import { yupResolver } from '@hookform/resolvers/yup';
import {
  Avatar,
  Button,
  EmptyState,
  LoadingState,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  SetPasswordInput,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { type PersonalGroupDeleteAction, type UpdateUserRequest, type UserResponse } from '@repo/shared/common';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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

const UserCard = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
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
  const { passwordError, passwordProps } = usePasswordRequirements(password);
  const roleOptions = [
    { label: t('user'), value: 'user' },
    { label: t('admin'), value: 'admin' },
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
      toast.success(t('users.created'));
      onCreated();
    },
    onError: (error) => toast.error(tApiErr(t, error, 'users.createFailed')),
  });

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('users.add')} disableClickOutside={isPending}>
      <ModalTitle>{t('users.add')}</ModalTitle>
      <Text.S color={theme.colors.text.secondary}>{t('users.createHelp')}</Text.S>
      <FormInput
        control={control}
        name="email"
        label={t('form.email')}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
      />
      <FormInput control={control} name="name" label={t('users.name')} />
      <Controller
        control={control}
        name="password"
        render={({ field }) => (
          <SetPasswordInput
            label={t('users.password')}
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            error={field.value ? passwordError : errors.password?.message}
            {...passwordProps}
          />
        )}
      />
      {canAssignRole && (
        <Controller
          control={control}
          name="role"
          render={({ field }) => (
            <Select
              label={t('role')}
              value={field.value}
              options={roleOptions}
              onValueChange={(value) => field.onChange(value as ManagedRole)}
              closeLabel={t('close')}
            />
          )}
        />
      )}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button
          onPress={() => handleSubmit((values) => create(values))()}
          loading={isPending}
          disabled={isPending || !!passwordError}
        >
          {t('create')}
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
      toast.success(t('users.deleted'));
      onDeleted();
    },
    onError: (error) => toast.error(tApiErr(t, error, 'users.deleteFailed')),
  });
  const actionOptions = [
    { label: t('users.transfer'), value: 'transfer' },
    { label: t('users.removeData'), value: 'delete' },
  ];

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('users.delete')} disableClickOutside={isPending}>
      <ModalTitle>{t('users.delete')}</ModalTitle>
      <Text.S>{t('users.deleteHelp', { name: user.name || user.email })}</Text.S>
      <CompactStack>
        <Select
          label={t('users.data')}
          value={personalGroupAction}
          options={actionOptions}
          onValueChange={(value) => setPersonalGroupAction(value as PersonalGroupDeleteAction)}
          closeLabel={t('close')}
        />
        <Text.S color={theme.colors.text.secondary}>
          {t(personalGroupAction === 'transfer' ? 'users.transferHelp' : 'users.removeDataHelp')}
        </Text.S>
      </CompactStack>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button variant="destructive" onPress={() => remove()} loading={isPending}>
          {t('users.delete')}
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
    isFetching,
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
    onError: (error) => toast.error(tApiErr(t, error, 'users.updateFailed')),
  });
  const refreshUsers = () => void queryClient.invalidateQueries({ queryKey: usersQueryKey });

  if (!canManage) {
    return <Text.S color={theme.colors.text.secondary}>{t('users.denied')}</Text.S>;
  }

  const isOwner = accountRole === 'owner';
  const listState = getListState(users.length, isFetching);
  const roleOptions = [
    { label: t('user'), value: 'user' },
    { label: t('admin'), value: 'admin' },
  ];

  return (
    <>
      <Text.S color={theme.colors.text.secondary}>{t('users.help')}</Text.S>
      <ActionRow>
        <Button onPress={() => openModal(<CreateUserModal server={server} onCreated={refreshUsers} />)}>
          {t('users.add')}
        </Button>
      </ActionRow>

      {isError && <Text.S color={theme.colors.text.secondary}>{t('users.loadFailed')}</Text.S>}
      {listState === 'loading' ? (
        <LoadingState label={t('loading')} />
      ) : !isError && listState === 'empty' ? (
        <EmptyState description={t('users.empty')} />
      ) : (
        <Section>
          {users.map((user) => {
            const isSelf = user.id === server.client.account?.id;
            const canManageUser = !isSelf && user.role !== 'owner' && (isOwner || user.role === 'user');
            const isDisabled = !!user.disabledAt;
            const displayName = user.name || user.email;
            const roleLabel = t(user.role);
            const stateLabel = t(isDisabled ? 'disabled' : 'users.active');

            return (
              <UserCard key={user.id}>
                <UserHeader>
                  <Avatar alt={displayName} color={user.color ?? colors.primary.default} size="md" />
                  <UserDetails>
                    <Text.M weight={600}>{displayName}</Text.M>
                    <Text.S color={theme.colors.text.secondary}>
                      {t('users.summary', {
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
                          label={t('role')}
                          hideLabel
                          value={user.role}
                          options={roleOptions}
                          onValueChange={(value) =>
                            updateUser({
                              id: user.id,
                              dto: { role: value as ManagedRole },
                              successKey: 'users.updated',
                            })
                          }
                          disabled={isUpdating}
                          closeLabel={t('close')}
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
                          successKey: isDisabled ? 'users.enabled' : 'users.disabled',
                        })
                      }
                    >
                      {t(isDisabled ? 'enable' : 'disable')}
                    </Button>
                    <Button
                      variant="destructive"
                      size="small"
                      disabled={isUpdating}
                      onPress={() =>
                        openModal(<DeleteUserModal server={server} user={user} onDeleted={refreshUsers} />)
                      }
                    >
                      {t('remove')}
                    </Button>
                  </UserControls>
                )}
              </UserCard>
            );
          })}
        </Section>
      )}
    </>
  );
}
