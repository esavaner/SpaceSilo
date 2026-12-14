import { useWindowDimensions } from 'react-native';
import { Link } from 'expo-router';
import styled from 'styled-components/native';
import { Avatar, Badge, EmptyState, Icon, LoadingState, Text, theme, useThemeColors } from '@repo/shared/native';
import { GroupOptionsDropdown } from './dropdowns/GroupOptions.dropdown';
import { getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import { useTranslation } from 'react-i18next';
import { type ReactNode, useState } from 'react';
import { ServerBadge } from './ServerBadge';

type Props = {
  groups?: GroupListItem[];
  loading?: boolean;
  emptyAction?: ReactNode;
  emptyText?: string;
  scrollable?: boolean;
  viewerIds?: string[];
};

const Grid = styled.View`
  width: 100%;
  flex-direction: row;
  flex-wrap: wrap;
`;

const CardSlot = styled.View<{ $columns: number; $menuOpen: boolean }>`
  width: ${({ $columns }) => `${100 / $columns}%`};
  padding: ${theme.spacing[150]};
  z-index: ${({ $menuOpen }) => ($menuOpen ? theme.zIndex.raised : theme.zIndex.base)};
`;

const Card = styled.Pressable<{ $owned: boolean }>`
  height: 100%;
  gap: ${theme.spacing[400]};
  padding: ${theme.spacing[400]};
  padding-right: 56px;
  border: ${theme.borderWeight[25]} solid
    ${({ $owned }) => ($owned ? theme.colors.primary.default : theme.colors.neutral.base)};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $owned }) => ($owned ? theme.colors.surface.stronger : theme.colors.surface.medium)};
  cursor: pointer;
  &:hover,
  &:focus-visible {
    background-color: ${theme.colors.surface.stronger};
  }
`;

const Options = styled.View`
  position: absolute;
  top: ${theme.spacing[300]};
  right: ${theme.spacing[300]};
  z-index: ${theme.zIndex.raised};
`;

const Row = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const CardHeading = styled.View`
  flex: 1;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const Badges = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
`;

const CardFooter = styled.View`
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
`;

const ColorSwatch = styled.View<{ $color?: string }>`
  width: 12px;
  height: 12px;
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius.full};
  background-color: ${({ $color }) => $color ?? 'transparent'};
`;

export const GroupList = ({ groups, loading, emptyAction, emptyText, scrollable = true, viewerIds = [] }: Props) => {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const colors = useThemeColors();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const columns = width >= theme.breakpointNumbers.md ? 3 : width >= theme.breakpointNumbers.sm ? 2 : 1;

  const formatCount = (value: number, label: 'member' | 'album' | 'photo') => {
    const nounKey = { album: 'albums', member: 'members', photo: 'photos' }[label];
    return `${value} ${t(`common.nouns.${nounKey}`)}`;
  };

  const content =
    groups && groups.length > 0 ? (
      <Grid>
        {groups.map((group) => {
          const isOwnedByViewer = viewerIds.includes(group.ownerId);
          const key = getGroupKey(group);

          return (
            <CardSlot key={key} $columns={columns} $menuOpen={openMenu === key}>
              <Options>
                <GroupOptionsDropdown
                  group={group}
                  canManage={isOwnedByViewer || group.access === 'owner'}
                  onOpenChange={(open) => setOpenMenu(open ? key : null)}
                />
              </Options>
              <Link
                href={{ pathname: '/group/[groupId]', params: { groupId: group.id, serverId: group.serverId } }}
                asChild
              >
                <Card $owned={isOwnedByViewer}>
                  <Row>
                    <Avatar alt={group.name} color={group.color ?? undefined} />
                    <CardHeading>
                      <Text.L style={{ flexShrink: 1 }}>{group.name}</Text.L>
                      {isOwnedByViewer && <Badge variant="info">{t('groups.badges.owned')}</Badge>}
                    </CardHeading>
                  </Row>
                  <Badges>
                    <ServerBadge serverId={group.serverId} />
                    <Badge>{formatCount(group.members?.length ?? 0, 'member')}</Badge>
                    <Badge>{formatCount(group.albumIds?.length ?? 0, 'album')}</Badge>
                    <Badge>{formatCount(group.photoIds?.length ?? 0, 'photo')}</Badge>
                  </Badges>
                  <CardFooter>
                    <ColorSwatch $color={group.color ?? undefined} />
                    <Row>
                      <Text.Caption color={theme.colors.text.secondary}>#{group.id.slice(0, 8)}</Text.Caption>
                      <Icon.ChevronRight size={16} color={colors.text.secondary} aria-hidden />
                    </Row>
                  </CardFooter>
                </Card>
              </Link>
            </CardSlot>
          );
        })}
      </Grid>
    ) : loading ? (
      <LoadingState label={t('common.status.loading')} />
    ) : (
      <EmptyState action={emptyAction} description={emptyText ?? t('groups.emptyFiltered')} style={{ width: '100%' }} />
    );

  return scrollable ? <ListScroller>{content}</ListScroller> : content;
};

const ListScroller = styled.ScrollView`
  flex: 1;
  width: 100%;
`;
