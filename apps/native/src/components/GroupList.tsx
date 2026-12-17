import { useState } from 'react';
import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';
import { groupLabel } from '@/utils/group-transfers';
import { GroupOptionsDropdown } from './dropdowns/GroupOptions.dropdown';
import { GroupIdentity } from './GroupIdentity';
import { Row, Section, SecondaryText, WrappingGrid } from './layout';

const Slot = styled.View<{ $open: boolean }>`
  flex-grow: 1;
  flex-basis: 300px;
  max-width: 100%;
  z-index: ${({ $open }) => ($open ? theme.zIndex.raised : theme.zIndex.base)};
`;

const Card = styled.Pressable`
  flex: 1;
  justify-content: space-between;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.weak};
  cursor: pointer;
  &:hover,
  &:focus-visible {
    border-color: ${theme.colors.primary.default};
    background-color: ${theme.colors.neutral.default};
  }
`;

const Menu = styled.View`
  position: absolute;
  top: ${theme.spacing[400]};
  right: ${theme.spacing[300]};
  z-index: ${theme.zIndex.raised};
`;

const Membership = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: ${theme.spacing[200]};
  flex-wrap: wrap;
  padding-top: ${theme.spacing[300]};
  border-top-width: ${theme.borderWeight[25]};
  border-top-color: ${theme.colors.neutral.base};
`;

export function GroupList({ groups }: { groups: GroupListItem[] }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { servers } = useServerContext();
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  return [true, false].map((personal) => {
    const section = groups.filter((group) => Boolean(group.personal) === personal);
    if (!section.length) return null;
    return (
      <Section key={String(personal)}>
        <Row>
          <Text.H3>{t(personal ? 'personal' : 'shared')}</Text.H3>
          <SecondaryText>{section.length}</SecondaryText>
        </Row>
        <WrappingGrid>
          {section.map((group) => {
            const server = servers.find(({ id }) => id === group.serverId);
            const owned = group.ownerId === server?.client.account?.id;
            const key = getGroupKey(group);
            const role = owned ? t('groups.yours') : t(`files.access.${group.access}`);
            const count = group.members.filter((member) => member.userId !== group.ownerId).length;
            const subtitle = [server?.label, personal && role].filter(Boolean).join(' · ');
            return (
              <Slot key={key} $open={openMenu === key}>
                <Link
                  href={{ pathname: '/group/[groupId]', params: { groupId: group.id, serverId: group.serverId } }}
                  asChild
                >
                  <Card>
                    <Row style={{ paddingRight: group.access === 'owner' ? 36 : 0 }}>
                      <GroupIdentity group={{ ...group, name: groupLabel(group, section) }} subtitle={subtitle} />
                      {group.access !== 'owner' && (
                        <Icon.ChevronRight size={18} color={colors.text.secondary} aria-hidden />
                      )}
                    </Row>
                    {!personal && (
                      <Membership>
                        <Text.S weight={700} color={owned ? theme.colors.primary.default : theme.colors.text.secondary}>
                          {role}
                        </Text.S>
                        <Row>
                          <Icon.Users size={16} color={colors.text.secondary} aria-hidden />
                          <SecondaryText>{`${count} ${t(count === 1 ? 'count.member' : 'count.members')}`}</SecondaryText>
                        </Row>
                      </Membership>
                    )}
                  </Card>
                </Link>
                {group.access === 'owner' && (
                  <Menu>
                    <GroupOptionsDropdown group={group} onOpenChange={(open) => setOpenMenu(open ? key : null)} />
                  </Menu>
                )}
              </Slot>
            );
          })}
        </WrappingGrid>
      </Section>
    );
  });
}
