import { ItemActionsDropdown } from './dropdowns/ItemActions.dropdown';
import { SettingsHeading, SettingsPanel } from './settings-layout';
import { CompactStack, InsetPanel, SecondaryText, WrappingRow } from './layout';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { tApiErr } from '@/i18n/translate';
import { useValidators } from '@/hooks/useValidators';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Avatar,
  Badge,
  Button,
  Icon,
  ListRow,
  LoadingState,
  Select,
  SetPasswordInput,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { FormModal } from './modals/Confirm.modal';
import { toast } from '@/lib/toast';
import {
  hasServerWideAccess,
  type PersonalGroupDeleteAction,
  type UpdateUserRequest,
  type UserResponse,
} from '@repo/shared/common';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

const CreateUserModal = ({ server, onCreated }: { server: ServerConnectionWithClient; onCreated: () => void }) => {
  const { t } = useTranslation();
  const validators = useValidators();
  const { closeModal } = useModal();
  const canAssignRole = server.client.account?.role === 'owner';
  const { passwordSchema, passwordProps } = usePasswordRequirements();
  const schema = validators.credentials.extend({
    name: z.string().trim(),
    password: passwordSchema,
    role: z.enum(['admin', 'user']),
  });
  type CreateUserForm = z.infer<typeof schema>;
  const {
    control,
    handleSubmit,
    setFocus,
    formState: { errors },
  } = useForm<CreateUserForm>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', name: '', password: '', role: 'user' },
  });
  const roleOptions = [
    { label: t('user'), value: 'user' },
    { label: t('admin'), value: 'admin' },
  ];
  const { mutate: create, isPending } = useMutation({
    mutationFn: (values: CreateUserForm) =>
      server.client.users.create({
        email: values.email,
        name: values.name || undefined,
        password: values.password,
        ...(canAssignRole ? { role: values.role } : {}),
      }),
    onSuccess: () => {
      closeModal();
      toast.success('userCreated', t('users.created'));
      onCreated();
    },
    onError: (error) => toast.error('userSaveFailed', tApiErr(t, error, 'users.createFailed')),
  });
  const submit = formSubmit(handleSubmit, create, isPending);

  return (
    <FormModal
      title={t('users.add')}
      confirmLabel={t('create')}
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={submit}
    >
      <Text.S color={theme.colors.text.secondary}>{t('users.createHelp')}</Text.S>
      <FormInput
        control={control}
        name="email"
        label={t('form.email')}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        {...formInputActions(submit, () => setFocus('name'))}
      />
      <FormInput
        control={control}
        name="name"
        label={t('users.name')}
        {...formInputActions(submit, () => setFocus('password'))}
      />
      <Controller
        control={control}
        name="password"
        render={({ field }) => (
          <SetPasswordInput
            ref={field.ref}
            label={t('users.password')}
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            error={errors.password?.message}
            {...formInputActions(submit)}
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
              onValueChange={field.onChange}
              closeLabel={t('close')}
            />
          )}
        />
      )}
    </FormModal>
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
      toast.success('userDeleted', t('users.deleted'));
      onDeleted();
    },
    onError: (error) => toast.error('userSaveFailed', tApiErr(t, error, 'users.deleteFailed')),
  });
  const actionOptions = [
    { label: t('users.transfer'), value: 'transfer' },
    { label: t('users.removeData'), value: 'delete' },
  ];

  return (
    <FormModal
      title={t('users.delete')}
      confirmLabel={t('users.delete')}
      destructive
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={() => remove()}
    >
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
    </FormModal>
  );
};

export function ServerUsers({ server }: { server: ServerConnectionWithClient }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const { openModal } = useModal();
  const account = server.client.account;
  const canManage = server.client.status === 'logged_in' && !!account && hasServerWideAccess(account.role);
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
      toast.success('userUpdated', t(variables.successKey));
    },
    onError: (error) => toast.error('userSaveFailed', tApiErr(t, error, 'users.updateFailed')),
  });
  const refreshUsers = () => void queryClient.invalidateQueries({ queryKey: usersQueryKey });

  if (!canManage) {
    return <Text.S color={theme.colors.text.secondary}>{t('users.denied')}</Text.S>;
  }

  const isOwner = account.role === 'owner';
  const visibleUsers = isOwner
    ? [users.find((user) => user.id === account.id) ?? account, ...users.filter((user) => user.id !== account.id)]
    : users;
  const showEmpty = !isPending && !isError && !visibleUsers.some((user) => user.role !== 'owner');
  const addUser = (
    <Button
      style={{ marginLeft: 'auto' }}
      onPress={() => openModal(<CreateUserModal server={server} onCreated={refreshUsers} />)}
    >
      <Icon.Plus size={18} aria-hidden />
      {t('users.add')}
    </Button>
  );

  const renderActions = (user: UserResponse) => {
    const isSelf = user.id === account.id;
    if (isSelf || user.role === 'owner' || (!isOwner && user.role !== 'user')) return null;

    const isDisabled = !!user.disabledAt;
    const actions = [
      {
        label: t(isDisabled ? 'enable' : 'disable'),
        icon: isDisabled ? <Icon.CircleCheck size={18} aria-hidden /> : <Icon.Pause size={18} aria-hidden />,
        onPress: () =>
          updateUser({
            id: user.id,
            dto: { disabled: !isDisabled },
            successKey: isDisabled ? 'users.enabled' : 'users.disabled',
          }),
      },
      {
        label: t('users.delete'),
        icon: <Icon.Trash size={18} color={colors.error.default} aria-hidden />,
        color: colors.error.default,
        onPress: () => openModal(<DeleteUserModal server={server} user={user} onDeleted={refreshUsers} />),
      },
    ];
    if (isOwner) {
      actions.unshift({
        label: t(user.role === 'admin' ? 'users.makeUser' : 'users.makeAdmin'),
        icon: <Icon.User size={18} aria-hidden />,
        onPress: () =>
          updateUser({
            id: user.id,
            dto: { role: user.role === 'admin' ? 'user' : 'admin' },
            successKey: 'users.updated',
          }),
      });
    }

    return (
      <ItemActionsDropdown
        label={t('users.actions', { name: user.name || user.email })}
        disabled={isUpdating}
        items={actions}
      />
    );
  };

  return (
    <SettingsPanel>
      <WrappingRow style={{ justifyContent: 'space-between' }}>
        <SettingsHeading
          icon={Icon.Users}
          title={t('users.accounts')}
          count={isPending || isError ? undefined : visibleUsers.length}
        />
        {!isPending && addUser}
      </WrappingRow>
      {isError && (
        <WrappingRow>
          <Text.S color={theme.colors.error.default}>{t('users.loadFailed')}</Text.S>
          <Button style={{ marginLeft: 'auto' }} size="small" variant="secondary" onPress={refreshUsers}>
            {t('retry')}
          </Button>
        </WrappingRow>
      )}
      {visibleUsers.map((user) => {
        const isDisabled = !!user.disabledAt;
        const displayName = user.name || user.email;

        return (
          <ListRow
            padded={false}
            key={user.id}
            leading={<Avatar alt={displayName} color={user.color ?? colors.primary.default} size="md" />}
            title={
              <WrappingRow>
                <Text.M weight={600} style={{ maxWidth: '100%' }}>
                  {displayName}
                </Text.M>
                <Badge size="sm" variant={user.role === 'user' ? 'neutral' : 'info'}>
                  {t(user.role)}
                </Badge>
                <Badge size="sm" variant={isDisabled ? 'warning' : 'success'}>
                  {t(isDisabled ? 'disabled' : 'users.active')}
                </Badge>
              </WrappingRow>
            }
            description={displayName !== user.email ? user.email : undefined}
            trailing={renderActions(user)}
          />
        );
      })}
      {isPending && <LoadingState label={t('loading')} />}
      {showEmpty && (
        <InsetPanel>
          <Text.M weight={600}>{t('users.empty')}</Text.M>
          <SecondaryText>{t('users.emptyHelp')}</SecondaryText>
        </InsetPanel>
      )}
    </SettingsPanel>
  );
}
