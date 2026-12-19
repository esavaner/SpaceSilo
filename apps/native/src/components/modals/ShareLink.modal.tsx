import type { CreateShareRequest, ShareLinkResponse } from '@repo/shared/common';
import {
  Button,
  Checkbox,
  Icon,
  Input,
  Modal,
  ModalButtons,
  ModalTitle,
  PasswordInput,
  Select,
  Text,
  useModal,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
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
      groupId: string;
      items: (CreateShareRequest['items'][number] & { name: string })[];
    }
);

export const FileShareModal = ({ files }: { files: FileListItem[] }) => (
  <ShareLinkModal
    source={{
      serverId: files[0].serverId,
      groupId: files[0].groupId,
      items: files.map((file) => ({
        kind: file.isDirectory ? 'folder' : 'file',
        name: file.name,
        target: file.uri,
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
      toast.success(t('sharing.copied'));
      closeModal();
    } else toast.error(t('sharing.manualCopy'));
  };

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('sharing.copy')}>
      <ModalTitle>{t('sharing.copy')}</ModalTitle>
      <Input label={t('sharing.url')} value={url} readOnly selectTextOnFocus />
      <SecondaryText>{t('sharing.reachability')}</SecondaryText>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal}>
          {t('close')}
        </Button>
        <Button onPress={copy}>
          <Icon.Copy size={18} aria-hidden />
          {t('sharing.copy')}
        </Button>
      </ModalButtons>
    </Modal>
  );
}

export function ShareLinkModal({ source }: { source: ShareTarget }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { servers } = useServerContext();
  const queryClient = useQueryClient();
  const { serverId, items, groupId } = source;
  const current = 'id' in source ? source : undefined;
  const title = t(current ? 'sharing.edit' : 'sharing.create');
  const server = servers.find(({ id }) => id === serverId);
  const [days, setDays] = useState(current ? (current.expiresAt ? 'keep' : '0') : '7');
  const [password, setPassword] = useState('');
  const [removePassword, setRemovePassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');

  const submit = async () => {
    if (!server || busy) return;
    setBusy(true);
    try {
      const expiresAt =
        days === 'keep'
          ? undefined
          : days === '0'
            ? null
            : new Date(Date.now() + Number(days) * 86_400_000).toISOString();
      const settings = { expiresAt, password: removePassword ? null : password || undefined };
      if ('id' in source) {
        await server.client.shares.update(source.id, { ...settings, revision: source.revision });
        toast.success(t('sharing.updated'));
        closeModal();
      } else {
        const result = await server.client.shares.create({
          groupId,
          items: source.items.map(({ kind, target }) => ({ kind, target })),
          ...settings,
        });
        setUrl(shareUrl(server.client.baseUrl, result.path));
      }
      setPassword('');
      void queryClient.invalidateQueries({ queryKey: ['shares', serverId] });
    } catch (error) {
      toast.error(tApiErr(t, error, current ? 'sharing.updateFailed' : 'sharing.createFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (url) return <CopyLinkModal url={url} />;
  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title} disableClickOutside={busy}>
      <ModalTitle>{title}</ModalTitle>
      <Section>
        <Text weight={700} numberOfLines={2}>
          {items.length > 1 ? `${items.length} ${t('count.items', { count: items.length })}` : items[0].name}
        </Text>
        {items.length > 1 && (
          <SecondaryText numberOfLines={3}>{items.map(({ name }) => name).join(', ')}</SecondaryText>
        )}
        <SecondaryText>{[server?.label, current?.groupName].filter(Boolean).join(' · ')}</SecondaryText>
        {items.some(({ kind }) => kind === 'folder') && <SecondaryText>{t('sharing.folderHelp')}</SecondaryText>}
        {items.some(({ kind }) => kind === 'album') && <SecondaryText>{t('sharing.albumHelp')}</SecondaryText>}
        {items.some(({ kind }) => kind === 'media') && <SecondaryText>{t('sharing.mediaHelp')}</SecondaryText>}
        <SecondaryText>{t('sharing.downloadHelp')}</SecondaryText>
        <Select
          label={t('sharing.expires')}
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
          disabled={removePassword}
          value={password}
          autoComplete="new-password"
          autoCapitalize="none"
          onChangeText={setPassword}
          showPasswordLabel={t('password.show')}
          hidePasswordLabel={t('password.hide')}
          maxLength={72}
        />
        {current?.passwordProtected && (
          <Checkbox checked={removePassword} onValueChange={setRemovePassword} label={t('sharing.removePassword')} />
        )}
      </Section>
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={busy}>
          {t('cancel')}
        </Button>
        <Button onPress={submit} loading={busy} disabled={!server}>
          {current ? t('save') : title}
        </Button>
      </ModalButtons>
    </Modal>
  );
}
