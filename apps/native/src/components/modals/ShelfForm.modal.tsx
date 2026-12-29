import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { requiredTrimmedString } from '@repo/shared/common';
import { ColorPicker, InputInfo, Select, Text, baseColors, randomHexColor } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { useShelfActions } from '@/hooks/useShelfActions';
import type { ShelfDetail } from '@/hooks/useShelfList';
import { useServerContext } from '@/providers/ServerProvider';
import { FormInput, formInputActions, formSubmit } from '../FormInput';
import { ShelfInviteFields, inviteMembers, type Invitee } from '../ShelfInviteFields';
import { SecondaryText, Section } from '../layout';

export function ShelfFormModal({ shelf }: { shelf?: Pick<ShelfDetail, 'id' | 'serverId' | 'name' | 'color'> }) {
  const { t } = useTranslation();
  const { servers, defaultDestination } = useServerContext();
  const { createShelf, updateShelf, isPending } = useShelfActions();
  const [serverId, setServerId] = useState(shelf?.serverId ?? defaultDestination?.id ?? '');
  const server = servers.find(({ id }) => id === serverId);
  const [selected, setSelected] = useState<Invitee[]>([]);
  const [color, setColor] = useState(() => (shelf ? shelf.color || undefined : randomHexColor()));
  const title = t(shelf ? 'shelves.edit' : 'shelves.create');
  const schema = z.object({
    name: requiredTrimmedString(t('shelves.nameRequired')),
    id: z.string().trim(),
  });

  const {
    handleSubmit,
    setFocus,
    control,
    formState: { isSubmitted },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      id: shelf?.id ?? '',
      name: shelf?.name ?? '',
    },
  });

  const submit = formSubmit(
    handleSubmit,
    ({ name, id }) => {
      if (!server) return;
      if (shelf) {
        updateShelf({ id: shelf.id, serverId, name, color });
      } else {
        createShelf({ serverId, name, id: id || undefined, color, members: inviteMembers(selected) });
      }
    },
    isPending
  );

  return (
    <FormModal
      size={shelf ? 'standard' : 'wide'}
      title={title}
      confirmLabel={t(shelf ? 'save' : selected.length ? 'shelves.createAndInvite' : 'create')}
      loading={isPending}
      onConfirm={submit}
    >
      <Section>
        {shelf || (servers.length === 1 && server) ? (
          <>
            <SecondaryText>
              {server?.label ?? t('connections.empty')}
              {shelf ? ` · #${shelf.id}` : ''}
            </SecondaryText>
            {isSubmitted && !server && <InputInfo error>{t('connections.notFound')}</InputInfo>}
          </>
        ) : (
          <Select
            required
            label={t('server')}
            closeLabel={t('close')}
            options={servers.map((item) => ({ value: item.id, label: item.label }))}
            value={serverId}
            error={isSubmitted && !server ? t('form.serverRequired') : undefined}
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
          required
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
        <ColorPicker
          label={t('shelves.color')}
          closeLabel={t('close')}
          randomizeLabel={t('randomizeColor')}
          value={color || baseColors.base.white}
          onValueChange={setColor}
          disabled={isPending}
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
