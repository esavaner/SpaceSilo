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
import { ShelfFormModal } from '@/components/modals/ShelfForm.modal';
import { ShelfList } from '@/components/ShelfList';
import { ServerErrors } from '@/components/ServerErrors';
import { compareShelves, useShelfList, type ShelfListItem } from '@/hooks/useShelfList';
import { OptionSection, PageOptionsDropdown, type LabelledOption } from '@/components/dropdowns/PageOptions.dropdown';
import { BaseLayout } from '@/components/base-layout';
import { useServerContext } from '@/providers/ServerProvider';
import { PendingShelfInvites } from '@/components/PendingShelfInvites';
import { getListState } from '@/utils/list-state';

const Content = styled.View`
  gap: ${theme.spacing[600]};
`;

type ShelfFilter = 'all' | 'owned' | 'personal' | 'shared' | 'with-members';

export default function SharingPage() {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const { servers, filteredServers } = useServerContext();
  const focused = useIsFocused();
  const [tab, setTab] = useState('shelves');
  const showingLinks = tab === 'links';
  const { shelves, shelfErrors, isShelvesFetching } = useShelfList({ enabled: focused && !showingLinks });
  const links = useServerQueries({
    resource: 'shares',
    servers: filteredServers,
    params: (server) => [server.client.account?.id],
    queryFn: (server) => server.client.shares.list(),
    enabled: focused && showingLinks,
  });
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ShelfFilter>('all');

  const filters: LabelledOption<ShelfFilter>[] = [
    { label: t('shelves.filter.all'), value: 'all' },
    { label: t('shelves.filter.owned'), value: 'owned' },
    { label: t('personal'), value: 'personal' },
    { label: t('shared'), value: 'shared' },
    { label: t('shelves.filter.members'), value: 'with-members' },
  ];

  const normalizedQuery = query.trim().toLowerCase();

  const matchesFilters = (shelf: ShelfListItem) => {
    const matchesSearch =
      normalizedQuery.length === 0 ||
      shelf.name.toLowerCase().includes(normalizedQuery) ||
      shelf.id.toLowerCase().includes(normalizedQuery) ||
      (shelf.color?.toLowerCase().includes(normalizedQuery) ?? false);

    if (!matchesSearch) {
      return false;
    }

    switch (filter) {
      case 'owned':
        return servers.find(({ id }) => id === shelf.serverId)?.client.account?.id === shelf.ownerId;
      case 'personal':
        return Boolean(shelf.personal);
      case 'shared':
        return !shelf.personal;
      case 'with-members':
        return shelf.memberCount > 0;
      default:
        return true;
    }
  };

  const visibleShelves = shelves.filter(matchesFilters).sort(compareShelves);
  const listState = getListState(visibleShelves.length, isShelvesFetching);

  const filtered = Boolean(normalizedQuery || filter !== 'all');
  const create = () => openModal(<ShelfFormModal />);

  return (
    <BaseLayout
      title={t('nav.sharing')}
      refresh={{ page: showingLinks ? 'shares' : 'shelves' }}
      refreshing={showingLinks ? links.isFetching && !links.isLoading : listState === 'refreshing'}
      search={showingLinks ? undefined : { label: t('shelves.search'), value: query, onChangeText: setQuery }}
      options={
        !showingLinks && (
          <PageOptionsDropdown label={t('nav.filters')} active={filter !== 'all'}>
            {({ close }) => (
              <OptionSection
                label={t('shelves.filter.show')}
                options={filters}
                value={filter}
                onChange={setFilter}
                close={close}
              />
            )}
          </PageOptionsDropdown>
        )
      }
      action={!showingLinks && <AddButton label={t('shelves.create')} onPress={create} disabled={!servers.length} />}
    >
      <Content>
        <Tabs
          accessibilityLabel={t('nav.sharing')}
          items={[
            { value: 'shelves', label: t('nav.shelves') },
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
            <PendingShelfInvites />
            <ServerErrors
              disconnected="visible"
              errors={shelfErrors}
              fallback={
                listState === 'empty' && (
                  <EmptyState
                    illustration={filtered ? searchIllustration : sharingIllustration}
                    title={t(filtered ? 'shelves.empty' : 'shelves.none')}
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
                        <Button onPress={create}>{t('shelves.create')}</Button>
                      ) : undefined
                    }
                  />
                )
              }
            />
            {visibleShelves.length > 0 && <ShelfList shelves={visibleShelves} />}
            {listState === 'loading' && <LoadingState label={t('loading')} />}
          </>
        )}
      </Content>
    </BaseLayout>
  );
}
