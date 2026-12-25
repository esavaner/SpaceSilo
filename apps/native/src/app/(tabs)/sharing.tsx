import styled from 'styled-components/native';
import sharingIllustration from '@/assets/images/sharing.png';
import searchIllustration from '@/assets/images/search.png';
import { AddButton } from '@/components/page-header';
import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, Icon, LoadingState, Tabs, theme, useModal } from '@repo/shared/native';
import { ShareLinkList } from '@/components/ShareLinkList';
import { useServerQueries } from '@/hooks/useServerQueries';
import { GroupFormModal } from '@/components/modals/GroupForm.modal';
import { GroupList } from '@/components/GroupList';
import { ServerErrors } from '@/components/ServerErrors';
import { compareGroups, useGroupList, type GroupListItem } from '@/hooks/useGroupList';
import { OptionSection, PageOptionsDropdown, type LabelledOption } from '@/components/dropdowns/PageOptions.dropdown';
import { BaseLayout } from '@/components/base-layout';
import { useServerContext } from '@/providers/ServerProvider';
import { PendingGroupInvites } from '@/components/PendingGroupInvites';
import { getListState } from '@/utils/list-state';

const Content = styled.View`
  gap: ${theme.spacing[600]};
`;

type GroupFilter = 'all' | 'owned' | 'personal' | 'shared' | 'with-members';

export default function SharingPage() {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const { servers, filteredServers } = useServerContext();
  const focused = useIsFocused();
  const [tab, setTab] = useState('groups');
  const showingLinks = tab === 'links';
  const { groups, groupErrors, isGroupsFetching } = useGroupList({ enabled: focused && !showingLinks });
  const links = useServerQueries({
    resource: 'shares',
    servers: filteredServers,
    params: (server) => [server.client.account?.id],
    queryFn: (server) => server.client.shares.list(),
    enabled: focused && showingLinks,
  });
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<GroupFilter>('all');

  const filters: LabelledOption<GroupFilter>[] = [
    { label: t('groups.filter.all'), value: 'all' },
    { label: t('groups.filter.owned'), value: 'owned' },
    { label: t('personal'), value: 'personal' },
    { label: t('shared'), value: 'shared' },
    { label: t('groups.filter.members'), value: 'with-members' },
  ];

  const normalizedQuery = query.trim().toLowerCase();

  const matchesFilters = (group: GroupListItem) => {
    const matchesSearch =
      normalizedQuery.length === 0 ||
      group.name.toLowerCase().includes(normalizedQuery) ||
      group.id.toLowerCase().includes(normalizedQuery) ||
      (group.color?.toLowerCase().includes(normalizedQuery) ?? false);

    if (!matchesSearch) {
      return false;
    }

    switch (filter) {
      case 'owned':
        return servers.find(({ id }) => id === group.serverId)?.client.account?.id === group.ownerId;
      case 'personal':
        return Boolean(group.personal);
      case 'shared':
        return !group.personal;
      case 'with-members':
        return group.memberCount > 0;
      default:
        return true;
    }
  };

  const visibleGroups = groups.filter(matchesFilters).sort(compareGroups);
  const listState = getListState(visibleGroups.length, isGroupsFetching);

  const filtered = Boolean(normalizedQuery || filter !== 'all');
  const create = () => openModal(<GroupFormModal />);

  return (
    <BaseLayout
      title={t('nav.sharing')}
      refresh={{ page: showingLinks ? 'shares' : 'groups' }}
      refreshing={showingLinks ? links.isFetching && !links.isLoading : listState === 'refreshing'}
      search={showingLinks ? undefined : { label: t('groups.search'), value: query, onChangeText: setQuery }}
      options={
        !showingLinks && (
          <PageOptionsDropdown label={t('nav.filters')} active={filter !== 'all'}>
            {({ close }) => (
              <OptionSection
                label={t('groups.filter.show')}
                options={filters}
                value={filter}
                onChange={setFilter}
                close={close}
              />
            )}
          </PageOptionsDropdown>
        )
      }
      action={!showingLinks && <AddButton label={t('groups.create')} onPress={create} disabled={!servers.length} />}
    >
      <Content>
        <Tabs
          accessibilityLabel={t('nav.sharing')}
          items={[
            { value: 'groups', label: t('nav.groups') },
            { value: 'links', label: t('sharing.links') },
          ]}
          value={tab}
          onValueChange={setTab}
        />
        {showingLinks ? (
          <>
            <ServerErrors
              disconnected="visible"
              errors={links.errors}
              fallback={
                !links.data.length &&
                !links.isLoading && (
                  <EmptyState
                    illustration={sharingIllustration}
                    title={t('sharing.empty')}
                    description={t('sharing.emptyHelp')}
                  />
                )
              }
            />
            {links.data.length > 0 && <ShareLinkList links={links.data} />}
            {!links.data.length && links.isLoading && <LoadingState label={t('loading')} />}
          </>
        ) : (
          <>
            {filter !== 'all' && (
              <Button size="small" variant="tertiary" accessibilityLabel={t('reset')} onPress={() => setFilter('all')}>
                {filters.find(({ value }) => value === filter)?.label}
                <Icon.X size={16} aria-hidden />
              </Button>
            )}
            <PendingGroupInvites />
            <ServerErrors
              disconnected="visible"
              errors={groupErrors}
              fallback={
                listState === 'empty' && (
                  <EmptyState
                    illustration={filtered ? searchIllustration : sharingIllustration}
                    title={t(filtered ? 'groups.empty' : 'groups.none')}
                    action={
                      filtered ? (
                        <Button
                          variant="tertiary"
                          onPress={() => {
                            setQuery('');
                            setFilter('all');
                          }}
                        >
                          {t('reset')}
                        </Button>
                      ) : servers.length ? (
                        <Button onPress={create}>{t('groups.create')}</Button>
                      ) : undefined
                    }
                  />
                )
              }
            />
            {visibleGroups.length > 0 && <GroupList groups={visibleGroups} />}
            {listState === 'loading' && <LoadingState label={t('loading')} />}
          </>
        )}
      </Content>
    </BaseLayout>
  );
}
