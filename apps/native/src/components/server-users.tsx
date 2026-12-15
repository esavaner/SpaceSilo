import { ItemActionsDropdown } from './dropdowns/ItemActions.dropdown';
import { CompactStack, Row, Section, WrappingRow } from './layout';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { tApiErr } from '@/i18n/translate';
import { useValidators } from '@/hooks/useValidators';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import { yupResolver } from '@hookform/resolvers/yup';
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  Icon,
  ListRow,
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
import * as yup from 'yup';

type ManagedRole = 'admin' | 'user';
type CreateUserForm = {
  email: string;
  name: string;
  password: string;
  role: ManagedRole;
};

const CreateUserModal = ({ server, onCreated }: { server: ServerConnectionWithClient; onCreated: () => void }) => {
  const { t } = useTranslation();
  const validators = useValidators();
  const { closeModal } = useModal();
  const canAssignRole = server.client.account?.role === 'owner';
  const { passwordSchema, passwordProps } = usePasswordRequirements();
  const schema = yup.object({
    email: validators.email,
    name: yup.string().trim().defined(),
    password: passwordSchema,
    role: yup.mixed<ManagedRole>().oneOf(['admin', 'user']).required(),
  }) satisfies yup.ObjectSchema<CreateUserForm>;
  const {
    control,
    handleSubmit,
    setFocus,
    formState: { errors },
  } = useForm<CreateUserForm>({
    resolver: yupResolver(schema),
    defaultValues: { email: '', name: '', password: '', role: 'user' },
  });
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
  const submit = formSubmit(handleSubmit, create, isPending);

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
        <Button onPress={submit} loading={isPending}>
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
  const account = server.client.account;
  const canManage = server.client.status === 'logged_in' && (account?.role === 'owner' || account?.role === 'admin');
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
    onError: (error) => toast.error(tApiErr(t, error, 'users.updateFailed')),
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
    <Button onPress={() => openModal(<CreateUserModal server={server} onCreated={refreshUsers} />)}>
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
    <Section>
      <WrappingRow style={{ justifyContent: 'space-between' }}>
        <Row>
          <Text.H3>{t('users.accounts')}</Text.H3>
          {!isPending && !isError && <Badge>{visibleUsers.length}</Badge>}
        </Row>
        {!isPending && !showEmpty && addUser}
      </WrappingRow>
      {isError && (
        <WrappingRow>
          <Text.S color={theme.colors.error.default}>{t('users.loadFailed')}</Text.S>
          <Button size="small" variant="secondary" onPress={refreshUsers}>
            {t('retry')}
          </Button>
        </WrappingRow>
      )}
      {visibleUsers.map((user) => {
        const isDisabled = !!user.disabledAt;
        const displayName = user.name || user.email;

        return (
          <ListRow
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
      {showEmpty && <EmptyState title={t('users.empty')} description={t('users.emptyHelp')} action={addUser} />}
    </Section>
  );
}
