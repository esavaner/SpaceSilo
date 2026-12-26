import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { hasShelfAccess, type ShelfMemberResponse } from '@repo/shared/common';
import { Button, Icon, LoadingState, Text, theme, useModal } from '@repo/shared/native';
import { BaseLayout } from '@/components/base-layout';
import { ShelfIdentity } from '@/components/ShelfIdentity';
import { ShelfMember } from '@/components/ShelfMember';
import { Row, SecondaryText, Section, SectionHeader, WrappingRow } from '@/components/layout';
import { ShelfOptionsDropdown } from '@/components/dropdowns/ShelfOptions.dropdown';
import { ShelfAddMembersModal } from '@/components/modals/ShelfAddMembers.modal';
import { ShelfExitModal } from '@/components/modals/ShelfExit.modal';
import { FormModal } from '@/components/modals/Confirm.modal';
import { getShelfAccess, type ShelfDetail } from '@/hooks/useShelfList';
import { useShelfActions } from '@/hooks/useShelfActions';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';

const Content = styled.View`
  gap: ${theme.spacing[600]};
  width: 100%;
  max-width: 1080px;
  align-self: center;
`;

const Columns = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: ${theme.spacing[400]};
`;

const Panel = styled(Section)`
  flex-grow: 1;
  flex-basis: 320px;
  max-width: 100%;
  padding: ${theme.spacing[400]};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.default};
`;

const InfoRow = ({ label, value }: { label: string; value: string }) => (
  <SectionHeader>
    <SecondaryText>{label}</SecondaryText>
    <Text.S selectable style={{ flexShrink: 1, textAlign: 'right' }}>
      {value}
    </Text.S>
  </SectionHeader>
);

function RemoveMemberModal({ shelf, member }: { shelf: ShelfDetail; member: ShelfMemberResponse }) {
  const { t } = useTranslation();
  const { removeMember, isPending } = useShelfActions();
  return (
    <FormModal
      title={t('removeNamed', { name: member.user.name || member.user.email })}
      message={t('shelves.removeMemberHelp', { shelf: shelf.name })}
      confirmLabel={t('remove')}
      destructive
      loading={isPending}
      disableClickOutside={isPending}
      onConfirm={() => removeMember({ id: shelf.id, serverId: shelf.serverId, userId: member.userId })}
    />
  );
}

export default function SingleShelfPage() {
  const { t, i18n } = useTranslation();
  const { shelfId, serverId } = useLocalSearchParams<{ shelfId: string; serverId?: string }>();
  const { allServers } = useServerContext();
  const { openModal } = useModal();
  const { updateMember, isPending } = useShelfActions();

  const getServerById = (id?: string) => (id ? allServers.find((server) => server.id === id) : undefined);

  const { data: shelf, isFetching } = useQuery<ShelfDetail | null>({
    queryKey: ['shelves', serverId ?? null, 'detail', shelfId],
    enabled: Boolean(shelfId),
    queryFn: async () => {
      if (!shelfId) {
        return null;
      }

      const loadShelf = async (server: ServerConnectionWithClient) => {
        const result = await server.client.shelves.findOne(shelfId);
        return { ...result, serverId: server.id };
      };
      const directServer = getServerById(serverId);
      if (directServer) return loadShelf(directServer);

      for (const server of allServers) {
        try {
          return await loadShelf(server);
        } catch {
          continue;
        }
      }

      return null;
    },
  });

  const currentServer = getServerById(shelf?.serverId ?? serverId);
  const refresh = { page: 'shelf', shelfId, serverId: currentServer?.id ?? serverId } as const;
  const currentAccount = currentServer?.client.account;
  const back = () => router.replace('/sharing');
  const header = { title: t('shelf'), back: { label: t('shelves.back'), onPress: back } };
  if (!shelf && isFetching) {
    return (
      <BaseLayout {...header} refresh={refresh}>
        <LoadingState label={t('shelves.loading')} />
      </BaseLayout>
    );
  }

  if (!shelf) {
    return (
      <BaseLayout {...header} refresh={refresh}>
        <Content>
          <Text.H2>{t('api.shelf.notFound')}</Text.H2>
        </Content>
      </BaseLayout>
    );
  }

  const access = getShelfAccess(shelf, currentAccount);
  const isOwner = shelf.ownerId === currentAccount?.id;
  const members = shelf.members.filter((member) => member.userId !== shelf.ownerId);
  const canLeave = members.some((member) => member.userId === currentAccount?.id);
  const canAdmin = !shelf.personal && hasShelfAccess(access, 'admin');
  const owner = isOwner ? currentAccount : shelf.members.find((member) => member.userId === shelf.ownerId)?.user;
  return (
    <BaseLayout {...header} refresh={refresh} refreshing={isFetching}>
      <Content>
        <SectionHeader style={{ zIndex: theme.zIndex.raised }}>
          <ShelfIdentity large shelf={shelf} subtitle={t(shelf.personal ? 'personal' : 'shared')} />
          {access === 'owner' && <ShelfOptionsDropdown shelf={shelf} onExit={back} />}
        </SectionHeader>
        <Columns>
          <Panel>
            <Text.H3>{t('shelves.info')}</Text.H3>
            <InfoRow label={t('server')} value={currentServer?.label ?? shelf.serverId} />
            <InfoRow label={t('shelfId')} value={shelf.id} />
            <InfoRow
              label={t('files.info.created')}
              value={new Date(shelf.createdAt).toLocaleDateString(i18n.language, { dateStyle: 'medium' })}
            />
          </Panel>
          <Panel style={{ flexGrow: 2, flexBasis: 390 }}>
            <WrappingRow style={{ justifyContent: 'space-between' }}>
              <Text.H3>{t('shelves.membership')}</Text.H3>
              {canAdmin && (
                <Button size="small" onPress={() => openModal(<ShelfAddMembersModal shelf={shelf} />)}>
                  <Icon.Plus size={16} aria-hidden />
                  {t('invites.add')}
                </Button>
              )}
            </WrappingRow>
            {!isOwner && <InfoRow label={t('files.info.access')} value={t(`files.access.${access}`)} />}
            {owner ? <ShelfMember user={owner} access="owner" /> : <InfoRow label={t('owner')} value={shelf.ownerId} />}
            {members.map((member, index) => {
              const canRemove = canAdmin && member.userId !== currentAccount?.id;
              return (
                <Row key={member.userId} style={{ zIndex: members.length - index }}>
                  <ShelfMember
                    user={member.user}
                    access={member.access}
                    disabled={isPending}
                    onChange={
                      canAdmin
                        ? (level) =>
                            updateMember({
                              id: shelf.id,
                              serverId: shelf.serverId,
                              userId: member.userId,
                              access: level,
                            })
                        : undefined
                    }
                    onRemove={
                      canRemove ? () => openModal(<RemoveMemberModal shelf={shelf} member={member} />) : undefined
                    }
                  />
                </Row>
              );
            })}
            {shelf.personal ? (
              <SecondaryText>{t('shelves.personalHelp')}</SecondaryText>
            ) : !members.length ? (
              <SecondaryText>{t('shelves.noMembers')}</SecondaryText>
            ) : null}
            {canLeave && (
              <Button
                variant="tertiary"
                style={{ alignSelf: 'flex-start' }}
                onPress={() => openModal(<ShelfExitModal action="leave" shelf={shelf} onSuccess={back} />)}
              >
                <Text.Button color={theme.colors.error.default}>{t('shelves.leave', { name: shelf.name })}</Text.Button>
              </Button>
            )}
          </Panel>
        </Columns>
      </Content>
    </BaseLayout>
  );
}
