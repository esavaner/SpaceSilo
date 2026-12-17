import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import styled from 'styled-components/native';
import { requiredTrimmedString } from '@repo/shared/common';
import {
  Button,
  ColorPicker,
  Icon,
  Modal,
  ModalButtons,
  ModalTitle,
  Select,
  Text,
  baseColors,
  theme,
  useModal,
} from '@repo/shared/native';
import { useGroupActions } from '@/hooks/useGroupActions';
import type { GroupDetail } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import { FormInput, formInputActions, formSubmit } from '../FormInput';
import { GroupInviteFields, inviteMembers, type Invitee } from '../GroupInviteFields';
import { Section, WrappingRow } from '../layout';

const Membership = styled(Section)`
  border-top-width: ${theme.borderWeight[25]};
  border-top-color: ${theme.colors.neutral.base};
  padding-top: ${theme.spacing[400]};
`;

const Swatch = styled.Pressable`
  align-items: center;
  justify-content: center;
  width: ${theme.spacing[800]};
  height: ${theme.spacing[800]};
  border-radius: ${theme.radius.full};
  cursor: pointer;
`;

const palette = [
  baseColors.blue[500],
  baseColors.teal[600],
  baseColors.purple[500],
  baseColors.blush[700],
  baseColors.slate[600],
];

export function GroupFormModal({ group }: { group?: GroupDetail }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { servers, defaultDestination } = useServerContext();
  const { createGroup, updateGroup, isPending } = useGroupActions();
  const [serverId, setServerId] = useState(group?.serverId ?? defaultDestination?.id ?? '');
  const server = servers.find(({ id }) => id === serverId);
  const [selected, setSelected] = useState<Invitee[]>([]);
  const title = t(group ? 'groups.edit' : 'groups.create');
  const schema = z.object({
    name: requiredTrimmedString(t('groups.nameRequired')),
    id: z.string().trim(),
    color: z.string(),
  });

  const { handleSubmit, setFocus, control } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      id: group?.id ?? '',
      name: group?.name ?? '',
      color: group ? group.color || '' : palette[0],
    },
  });

  const submit = formSubmit(
    handleSubmit,
    ({ name, id, color }) => {
      if (!server) return;
      if (group) {
        updateGroup({ id: group.id, serverId, name, color: color || undefined });
      } else {
        createGroup({ serverId, name, id: id || undefined, color, members: inviteMembers(selected) });
      }
    },
    isPending
  );

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <Section>
        {!group && <Text.H3>{t('groups.info')}</Text.H3>}
        {group || (servers.length === 1 && server) ? (
          <Text.S color={theme.colors.text.secondary}>
            {server?.label ?? t('connections.empty')}
            {group ? ` · #${group.id}` : ''}
          </Text.S>
        ) : (
          <Select
            label={t('server')}
            closeLabel={t('close')}
            options={servers.map((item) => ({ value: item.id, label: item.label }))}
            value={serverId}
            disabled={isPending}
            onValueChange={(id) => {
              if (id !== serverId) setSelected([]);
              setServerId(id);
            }}
          />
        )}
        <FormInput
          control={control}
          name="name"
          label={t('name')}
          disabled={isPending}
          {...formInputActions(submit, group ? undefined : () => setFocus('id'))}
        />
        {!group && (
          <FormInput
            control={control}
            name="id"
            label={t('groups.customId')}
            placeholder={t('groups.autoId')}
            autoCapitalize="none"
            autoCorrect={false}
            disabled={isPending}
            {...formInputActions(submit)}
          />
        )}
        <Controller
          control={control}
          name="color"
          render={({ field }) => (
            <WrappingRow style={{ alignItems: 'flex-end' }}>
              <ColorPicker
                label={t('groups.color')}
                closeLabel={t('close')}
                value={field.value || baseColors.base.white}
                onValueChange={field.onChange}
                disabled={isPending}
              />
              <WrappingRow style={{ minHeight: 40 }}>
                {palette.map((color) => (
                  <Swatch
                    key={color}
                    accessibilityRole="button"
                    accessibilityLabel={`${t('groups.color')} ${color}`}
                    accessibilityState={{ selected: field.value === color }}
                    disabled={isPending}
                    style={{ backgroundColor: color }}
                    onPress={() => field.onChange(color)}
                  >
                    {field.value === color && <Icon.Check color={baseColors.base.white} size={18} aria-hidden />}
                  </Swatch>
                ))}
              </WrappingRow>
            </WrappingRow>
          )}
        />
      </Section>
      {!group && server && (
        <Membership>
          <Text.H3>{t('groups.membership')}</Text.H3>
          <GroupInviteFields
            key={serverId}
            serverId={serverId}
            excluded={server.client.account ? [server.client.account.id] : []}
            selected={selected}
            onChange={setSelected}
            disabled={isPending}
          />
        </Membership>
      )}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button onPress={submit} disabled={!server} loading={isPending}>
          {t(group ? 'save' : selected.length ? 'groups.createAndInvite' : 'create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
}
