import { sharePasswordError } from '@/hooks/useValidators';
import { formInputActions } from '../FormInput';
import { passwordLabels } from '@/i18n/control-labels';
import { DAY_MS, type CreateShareRequest, type ShareLinkResponse } from '@repo/shared/common';
import { Checkbox, Input, InputInfo, PasswordInput, Select, Text, useModal } from '@repo/shared/native';
import { FormModal } from './Confirm.modal';
import { toast } from '@/lib/toast';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FileListItem } from '@/hooks/useFileList';
import { useServerContext } from '@/providers/ServerProvider';
import { tApiErr } from '@/i18n/translate';
import { shareUrl } from '@/lib/share-url';
import { SecondaryText, Section } from '../layout';

type ShareTarget = {
  serverId: string;
} & (
  | ShareLinkResponse
  | {
      shelfId: string;
      items: (CreateShareRequest['items'][number] & { name: string })[];
    }
);

export function shareItemNames(items: { name: string }[], count: number) {
  return items.map(({ name }) => name).join(', ') + (count > items.length ? '…' : '');
}

export const FileShareModal = ({ files }: { files: FileListItem[] }) => (
  <ShareLinkModal
    source={{
      serverId: files[0].serverId,
      shelfId: files[0].shelfId,
      items: files.map((file) => ({
        kind: file.isDirectory ? 'folder' : 'file',
        name: file.name,
        target: file.uri,
        version: file.version,
      })),
    }}
  />
);

export async function copyShareUrl(url: string) {
  try {
    // Load the device module only on use, so a client awaiting a native rebuild can still select the URL.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const clipboard = require('expo-clipboard') as typeof import('expo-clipboard');
    return await clipboard.setStringAsync(url);
  } catch {
    // Web clipboard access can be unavailable on a LAN or outside a user gesture.
    return false;
  }
}

export function CopyLinkModal({ url }: { url: string }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const copy = async () => {
    if (await copyShareUrl(url)) {
      toast.success('linkCopied', t('sharing.copied'));
      closeModal();
    } else toast.error('linkCopyFailed', t('sharing.manualCopy'));
  };

  return (
    <FormModal title={t('sharing.copy')} cancelLabel={t('close')} confirmLabel={t('sharing.copy')} onConfirm={copy}>
      <Input label={t('sharing.url')} info={t('sharing.reachability')} value={url} readOnly selectTextOnFocus />
    </FormModal>
  );
}

export function ShareLinkModal({ source }: { source: ShareTarget }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { servers } = useServerContext();
  const queryClient = useQueryClient();
  const { serverId, items, shelfId } = source;
  const current = 'id' in source ? source : undefined;
  const count = current?.itemCount ?? items.length;
  const kinds = current?.itemKinds ?? items.map(({ kind }) => kind);
  const title = t(current ? 'sharing.edit' : 'sharing.create');
  const server = servers.find(({ id }) => id === serverId);
  const [days, setDays] = useState(current ? (current.expiresAt ? 'keep' : '0') : '7');
  const [password, setPassword] = useState('');
  const [removePassword, setRemovePassword] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');

  const passwordError = removePassword ? undefined : sharePasswordError(password);
  const submit = async () => {
    setSubmitted(true);
    if (!server || busy || passwordError) return;
    setBusy(true);
    try {
      const expiresAt =
        days === 'keep' ? undefined : days === '0' ? null : new Date(Date.now() + Number(days) * DAY_MS).toISOString();
      const settings = { expiresAt, password: removePassword ? null : password || undefined };
      if ('id' in source) {
        await server.client.shares.update(source.id, { ...settings, revision: source.revision });
        toast.success('linkUpdated', t('sharing.updated'));
        closeModal();
      } else {
        const result = await server.client.shares.create({
          shelfId,
          items: source.items.map(({ kind, target, version }) => ({ kind, target, version })),
          ...settings,
        });
        setUrl(shareUrl(server.client.baseUrl, result.path));
      }
      setPassword('');
      void queryClient.invalidateQueries({ queryKey: ['shares', serverId] });
    } catch (error) {
      toast.error('linkSaveFailed', tApiErr(t, error, current ? 'sharing.updateFailed' : 'sharing.createFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (url) return <CopyLinkModal url={url} />;
  return (
    <FormModal title={title} confirmLabel={current ? t('save') : title} loading={busy} onConfirm={submit}>
      <Section>
        <Text weight={700} numberOfLines={2}>
          {count > 1 ? `${count} ${t('count.item', { count })}` : items[0].name}
        </Text>
        {count > 1 && <SecondaryText numberOfLines={3}>{shareItemNames(items, count)}</SecondaryText>}
        <SecondaryText>{[server?.label, current?.shelfName].filter(Boolean).join(' · ')}</SecondaryText>
        {submitted && !server && <InputInfo error>{t('connections.notFound')}</InputInfo>}
        {kinds.includes('folder') && <SecondaryText>{t('sharing.folderHelp')}</SecondaryText>}
        {kinds.includes('album') && <SecondaryText>{t('sharing.albumHelp')}</SecondaryText>}
        {kinds.includes('media') && <SecondaryText>{t('sharing.mediaHelp')}</SecondaryText>}
        <SecondaryText>{t('sharing.downloadHelp')}</SecondaryText>
        <Select
          label={t('sharing.expires')}
          disabled={busy}
          closeLabel={t('close')}
          options={[
            ...(current?.expiresAt ? [{ value: 'keep', label: new Date(current.expiresAt).toLocaleString() }] : []),
            ...['1', '7', '30', '0'].map((value) => ({
              value,
              label: t(value === '0' ? 'never' : 'sharing.days' + value),
            })),
          ]}
          value={days}
          onValueChange={setDays}
        />
        <PasswordInput
          label={t(current?.passwordProtected ? 'sharing.replacePassword' : 'sharing.optionalPassword')}
          disabled={busy || removePassword}
          value={password}
          autoComplete="new-password"
          {...formInputActions(submit)}
          onChangeText={setPassword}
          {...passwordLabels(t)}
          error={submitted && passwordError ? t(passwordError) : undefined}
        />
        {current?.passwordProtected && (
          <Checkbox
            disabled={busy}
            checked={removePassword}
            onValueChange={setRemovePassword}
            label={t('sharing.removePassword')}
          />
        )}
      </Section>
    </FormModal>
  );
}
