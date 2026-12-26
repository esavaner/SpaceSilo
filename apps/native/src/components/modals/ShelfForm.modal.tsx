import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import styled from 'styled-components/native';
import { requiredTrimmedString } from '@repo/shared/common';
import { ColorPicker, Icon, Select, Text, baseColors, theme } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useShelfActions } from '@/hooks/useShelfActions';
import type { ShelfDetail } from '@/hooks/useShelfList';
import { useServerContext } from '@/providers/ServerProvider';
import { FormInput, formInputActions, formSubmit } from '../FormInput';
import { ShelfInviteFields, inviteMembers, type Invitee } from '../ShelfInviteFields';
import { Section, WrappingRow } from '../layout';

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

export function ShelfFormModal({ shelf }: { shelf?: Pick<ShelfDetail, 'id' | 'serverId' | 'name' | 'color'> }) {
  const { t } = useTranslation();
  const { servers, defaultDestination } = useServerContext();
  const { createShelf, updateShelf, isPending } = useShelfActions();
  const [serverId, setServerId] = useState(shelf?.serverId ?? defaultDestination?.id ?? '');
  const server = servers.find(({ id }) => id === serverId);
  const [selected, setSelected] = useState<Invitee[]>([]);
  const title = t(shelf ? 'shelves.edit' : 'shelves.create');
  const schema = z.object({
    name: requiredTrimmedString(t('shelves.nameRequired')),
    id: z.string().trim(),
    color: z.string(),
  });

  const { handleSubmit, setFocus, control } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      id: shelf?.id ?? '',
      name: shelf?.name ?? '',
      color: shelf ? shelf.color || '' : palette[0],
    },
  });

  const submit = formSubmit(
    handleSubmit,
    ({ name, id, color }) => {
      if (!server) return;
      if (shelf) {
        updateShelf({ id: shelf.id, serverId, name, color: color || undefined });
      } else {
        createShelf({ serverId, name, id: id || undefined, color, members: inviteMembers(selected) });
      }
    },
    isPending
  );

  return (
    <FormModal
      title={title}
      confirmLabel={t(shelf ? 'save' : selected.length ? 'shelves.createAndInvite' : 'create')}
      disableClickOutside={false}
      loading={isPending}
      confirmDisabled={!server}
      onConfirm={submit}
    >
      <Section>
        {shelf || (servers.length === 1 && server) ? (
          <Text.S color={theme.colors.text.secondary}>
            {server?.label ?? t('connections.empty')}
            {shelf ? ` · #${shelf.id}` : ''}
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
          {...formInputActions(submit, shelf ? undefined : () => setFocus('id'))}
        />
        {!shelf && (
          <FormInput
            control={control}
            name="id"
            label={t('shelves.customId')}
            placeholder={t('shelves.autoId')}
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
                label={t('shelves.color')}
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
                    accessibilityLabel={`${t('shelves.color')} ${color}`}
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
      {!shelf && server && (
        <Section>
          <Text.M weight={600}>{t('shelves.membership')}</Text.M>
          <ShelfInviteFields
            key={serverId}
            serverId={serverId}
            excluded={server.client.account ? [server.client.account.id] : []}
            selected={selected}
            onChange={setSelected}
            disabled={isPending}
          />
        </Section>
      )}
    </FormModal>
  );
}
