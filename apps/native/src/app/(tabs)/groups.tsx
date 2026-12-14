import { useIsFocused } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Button, Icon, Input, useModal, useThemeColors } from '@repo/shared/native';
import { GroupFormModal } from '@/components/modals/GroupForm.modal';
import { GroupList } from '@/components/GroupList';
import { ServerErrors } from '@/components/ServerErrors';
import { useGroupList } from '@/hooks/useGroupList';
import { GroupFilterOptions, type GroupFilter } from '@/components/dropdowns/GroupFilter.dropdown';
import { PageOptionsDropdown } from '@/components/dropdowns/PageOptions.dropdown';
import { BaseLayout, BaseLayoutHeaderActions } from '@/components/base-layout';
import { useServerContext } from '@/providers/ServerProvider';
import { type GroupListItem } from '@/hooks/useGroupList';
import { PendingGroupInvites } from '@/components/PendingGroupInvites';
import { getListState } from '@/utils/list-state';

const SearchField = styled.View`
  flex: 1;
  min-width: 200px;
`;

export default function GroupsPage() {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const { servers } = useServerContext();
  const { groups, groupErrors, isGroupsFetching } = useGroupList({ enabled: useIsFocused() });
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<GroupFilter>('all');

  const viewerIds = servers
    .map((server) => server.client.account?.id)
    .filter((value): value is string => Boolean(value));
  const normalizedQuery = query.trim().toLowerCase();

  const matchesFilters = (group: GroupListItem) => {
    const isOwned = viewerIds.includes(group.ownerId);
    const hasMembers = (group.members?.length ?? 0) > 0;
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
        return isOwned;
      case 'personal':
        return Boolean(group.personal);
      case 'shared':
        return !group.personal;
      case 'with-members':
        return hasMembers;
      default:
        return true;
    }
  };

  const visibleGroups = [...(groups ?? [])]
    .filter(matchesFilters)
    .sort((left, right) => Number(Boolean(right.personal)) - Number(Boolean(left.personal)));
  const listState = getListState(visibleGroups.length, isGroupsFetching);

  return (
    <BaseLayout
      refresh={{ page: 'groups' }}
      refreshing={listState === 'refreshing'}
      header={(refreshButton) => (
        <>
          <SearchField>
            <Input
              value={query}
              onChangeText={setQuery}
              label={t('groups.searchPlaceholder')}
              hideLabel
              placeholder={t('groups.searchPlaceholder')}
              leftIcon={<Icon.Search color={colors.text.secondary} size={16} aria-hidden />}
            />
          </SearchField>
          <PageOptionsDropdown>
            {({ close }) => <GroupFilterOptions value={filter} onChange={setFilter} close={close} />}
          </PageOptionsDropdown>
          <BaseLayoutHeaderActions>
            {refreshButton}
            <Button onPress={() => openModal(<GroupFormModal />)}>
              <Icon.Plus size={18} aria-hidden />
              {t('create')}
            </Button>
          </BaseLayoutHeaderActions>
          <ServerErrors errors={groupErrors} />
        </>
      )}
    >
      <PendingGroupInvites />
      <GroupList
        groups={visibleGroups}
        loading={listState === 'loading'}
        viewerIds={viewerIds}
        scrollable={false}
        emptyText={t('groups.emptyFiltered')}
        emptyAction={
          !normalizedQuery && filter === 'all' && groups.length === 0 ? (
            <Button onPress={() => openModal(<GroupFormModal />)} style={{ alignSelf: 'flex-start' }}>
              <Icon.Plus size={18} aria-hidden />
              {t('create')}
            </Button>
          ) : undefined
        }
      />
    </BaseLayout>
  );
}
