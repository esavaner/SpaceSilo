import styled from 'styled-components/native';
import { Row, ItemDetails, WrappingRow } from '@/components/layout';
import { useIsFocused } from 'expo-router';
import { Fragment, useState } from 'react';
import { useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, Icon, Input, LoadingState, theme, useModal, useThemeColors } from '@repo/shared/native';
import { GroupFormModal } from '@/components/modals/GroupForm.modal';
import { GroupList } from '@/components/GroupList';
import { ServerErrors } from '@/components/ServerErrors';
import { compareGroups, useGroupList, type GroupListItem } from '@/hooks/useGroupList';
import { OptionSection, PageOptionsDropdown, type LabelledOption } from '@/components/dropdowns/PageOptions.dropdown';
import { BaseLayout, BaseLayoutHeaderActions } from '@/components/base-layout';
import { useServerContext } from '@/providers/ServerProvider';
import { PendingGroupInvites } from '@/components/PendingGroupInvites';
import { getListState } from '@/utils/list-state';

const Content = styled.View`
  gap: ${theme.spacing[600]};
  padding: ${theme.spacing[400]};
`;

type GroupFilter = 'all' | 'owned' | 'personal' | 'shared' | 'with-members';

export default function GroupsPage() {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const compact = useWindowDimensions().width < theme.breakpointNumbers.sm;
  const { openModal } = useModal();
  const { servers } = useServerContext();
  const { groups, groupErrors, isGroupsFetching } = useGroupList({ enabled: useIsFocused() });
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
        return group.members.some((member) => member.userId !== group.ownerId);
      default:
        return true;
    }
  };

  const visibleGroups = groups.filter(matchesFilters).sort(compareGroups);
  const listState = getListState(visibleGroups.length, isGroupsFetching);

  const filtered = Boolean(normalizedQuery || filter !== 'all');
  const create = () => openModal(<GroupFormModal />);

  const toolbar = (
    <WrappingRow style={compact ? { width: '100%' } : { flex: 1 }}>
      <Row style={{ flexGrow: 1, flexBasis: 260, maxWidth: '100%' }}>
        <ItemDetails>
          <Input
            value={query}
            onChangeText={setQuery}
            label={t('groups.search')}
            hideLabel
            placeholder={t('groups.search')}
            leftIcon={<Icon.Search color={colors.text.secondary} size={16} aria-hidden />}
          />
        </ItemDetails>
        <PageOptionsDropdown label={t('groups.filter.title')}>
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
      </Row>
      {filter !== 'all' && (
        <Button size="small" variant="tertiary" accessibilityLabel={t('reset')} onPress={() => setFilter('all')}>
          {filters.find(({ value }) => value === filter)?.label}
          <Icon.X size={16} aria-hidden />
        </Button>
      )}
    </WrappingRow>
  );

  return (
    <BaseLayout
      refresh={{ page: 'groups' }}
      refreshing={listState === 'refreshing'}
      header={(refreshButton) => (
        <Fragment key="groups">
          {!compact && toolbar}
          <BaseLayoutHeaderActions>
            <Row>{refreshButton}</Row>
            <Button onPress={create} disabled={!servers.length}>
              <Icon.Plus size={18} aria-hidden />
              {t('create')}
            </Button>
          </BaseLayoutHeaderActions>
          {compact && toolbar}
        </Fragment>
      )}
    >
      <Content>
        <ServerErrors disconnected="visible" errors={groupErrors} />
        <PendingGroupInvites />
        {visibleGroups.length ? (
          <GroupList groups={visibleGroups} />
        ) : listState === 'loading' ? (
          <LoadingState label={t('loading')} />
        ) : (
          <EmptyState
            description={t(filtered ? 'groups.empty' : 'groups.none')}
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
        )}
      </Content>
    </BaseLayout>
  );
}
