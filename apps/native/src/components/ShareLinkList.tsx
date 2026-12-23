import type { ShareLinkResponse } from '@repo/shared/common';
import { Badge, Button, Icon, Text, useModal } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useServerContext } from '@/providers/ServerProvider';
import { tApiErr } from '@/i18n/translate';
import { shareUrl } from '@/lib/share-url';
import { serverLabel } from '@/utils/group-transfers';
import { ItemDetails, Panel, Row, Section, SecondaryText, WrappingRow } from './layout';
import { CopyLinkModal, copyShareUrl, shareItemNames, ShareLinkModal } from './modals/ShareLink.modal';
import { ConfirmModal } from './modals/Confirm.modal';

type Link = ShareLinkResponse & { serverId: string };

function ShareCard({ link }: { link: Link }) {
  const { t, i18n } = useTranslation();
  const { openModal } = useModal();
  const { servers } = useServerContext();
  const queryClient = useQueryClient();
  const [copying, setCopying] = useState(false);
  const server = servers.find(({ id }) => id === link.serverId);
  if (!server) return null;
  const { client } = server;
  const expired = !!link.expiresAt && Date.parse(link.expiresAt) <= Date.now();
  const active = !expired && !link.revokedAt;
  const date = (value: string) => new Date(value).toLocaleString(i18n.language);
  const status = link.revokedAt
    ? t('sharing.revokedAt', { date: date(link.revokedAt) })
    : link.expiresAt
      ? t(expired ? 'sharing.expiredAt' : 'sharing.until', { date: date(link.expiresAt) })
      : t('sharing.noExpiry');
  const first = link.items[0];
  const multiple = link.itemCount > 1;
  const name = multiple ? `${link.itemCount} ${t('count.items', { count: link.itemCount })}` : first.name;
  const KindIcon = multiple
    ? Icon.Copy
    : { folder: Icon.Folder, file: Icon.FileText, media: Icon.Image, album: Icon.Image }[first.kind];

  const copy = async () => {
    setCopying(true);
    try {
      const { path } = await client.shares.copy(link.id);
      const url = shareUrl(client.baseUrl, path);
      if (await copyShareUrl(url)) toast.success('linkCopied', t('sharing.copied'));
      else openModal(<CopyLinkModal url={url} />);
    } catch (error) {
      toast.error('linkCopyFailed', tApiErr(t, error, 'sharing.copyFailed'));
    } finally {
      setCopying(false);
    }
  };

  const revoke = () =>
    openModal(
      <ConfirmModal
        title={t('sharing.revoke')}
        message={t('sharing.confirm', { name })}
        confirmLabel={t('sharing.revoke')}
        destructive
        onConfirm={async () => {
          try {
            await client.shares.revoke(link.id);
            void queryClient.invalidateQueries({ queryKey: ['shares', link.serverId] });
            toast.success('linkRevoked', t('sharing.revoked'));
          } catch (error) {
            toast.error('linkSaveFailed', tApiErr(t, error, 'sharing.revokeFailed'));
          }
        }}
      />
    );

  return (
    <Panel>
      <Row>
        <KindIcon size={22} aria-hidden />
        <ItemDetails>
          <Text weight={700} numberOfLines={2}>
            {name}
          </Text>
          <SecondaryText>
            {serverLabel(server, servers)} · {link.groupName}
          </SecondaryText>
        </ItemDetails>
        <Badge>{`${link.views} ${t(link.views === 1 ? 'sharing.viewCount' : 'sharing.views')}`}</Badge>
      </Row>
      {multiple && <SecondaryText numberOfLines={2}>{shareItemNames(link.items, link.itemCount)}</SecondaryText>}
      <SecondaryText>
        {[
          link.passwordProtected && t('sharing.protected'),
          t('sharing.createdAt', { date: date(link.createdAt) }),
          status,
        ]
          .filter(Boolean)
          .join(' · ')}
      </SecondaryText>
      {active && (
        <WrappingRow>
          <Button size="small" variant="secondary" onPress={copy} loading={copying}>
            <Icon.Copy size={16} aria-hidden />
            {t('sharing.copy')}
          </Button>
          <Button size="small" variant="tertiary" onPress={() => openModal(<ShareLinkModal source={link} />)}>
            {t('edit')}
          </Button>
          <Button size="small" variant="tertiary" onPress={revoke}>
            {t('sharing.revoke')}
          </Button>
        </WrappingRow>
      )}
    </Panel>
  );
}

export function ShareLinkList({ links }: { links: Link[] }) {
  return (
    <Section>
      {[...links]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((link) => (
          <ShareCard key={link.serverId + ':' + link.id} link={link} />
        ))}
    </Section>
  );
}
