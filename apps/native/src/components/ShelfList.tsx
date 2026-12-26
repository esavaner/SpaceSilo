import { useState } from 'react';
import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import { getShelfKey, type ShelfListItem } from '@/hooks/useShelfList';
import { useServerContext } from '@/providers/ServerProvider';
import { shelfLabel } from '@/utils/shelf-transfers';
import { ShelfOptionsDropdown } from './dropdowns/ShelfOptions.dropdown';
import { ShelfIdentity } from './ShelfIdentity';
import { Row, Section, SecondaryText, useCardGrid, WrappingGrid } from './layout';

const Slot = styled.View<{ $open: boolean }>`
  max-width: 100%;
  z-index: ${({ $open }) => ($open ? theme.zIndex.raised : theme.zIndex.base)};
`;

const Card = styled.Pressable`
  flex: 1;
  justify-content: space-between;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.weak};
  cursor: pointer;
  &:hover,
  &:focus-visible {
    background-color: ${theme.colors.surface.default};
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
`;

export function ShelfList({ shelves }: { shelves: ShelfListItem[] }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { servers } = useServerContext();
  const { cardWidth, onLayout } = useCardGrid(300);
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  return [true, false].map((personal) => {
    const section = shelves.filter((shelf) => Boolean(shelf.personal) === personal);
    if (!section.length) return null;
    return (
      <Section key={String(personal)}>
        <Row>
          <Text.H3>{t(personal ? 'personal' : 'shared')}</Text.H3>
          <SecondaryText>{section.length}</SecondaryText>
        </Row>
        <WrappingGrid onLayout={onLayout}>
          {section.map((shelf) => {
            const server = servers.find(({ id }) => id === shelf.serverId);
            const owned = shelf.ownerId === server?.client.account?.id;
            const key = getShelfKey(shelf);
            const role = owned ? t('shelves.yours') : t(`files.access.${shelf.access}`);
            const count = shelf.memberCount;
            const subtitle = [server?.label, personal && role].filter(Boolean).join(' · ');
            return (
              <Slot key={key} style={{ width: cardWidth }} $open={openMenu === key}>
                <Link
                  href={{ pathname: '/shelf/[shelfId]', params: { shelfId: shelf.id, serverId: shelf.serverId } }}
                  asChild
                >
                  <Card>
                    <Row style={{ paddingRight: shelf.access === 'owner' ? 36 : 0 }}>
                      <ShelfIdentity shelf={{ ...shelf, name: shelfLabel(shelf, section) }} subtitle={subtitle} />
                      {shelf.access !== 'owner' && (
                        <Icon.ChevronRight size={18} color={colors.text.secondary} aria-hidden />
                      )}
                    </Row>
                    {!personal && (
                      <Membership>
                        <Text.S
                          weight={700}
                          color={owned ? theme.colors.primary.inverted : theme.colors.text.secondary}
                        >
                          {role}
                        </Text.S>
                        <Row>
                          <Icon.Users size={16} color={colors.text.secondary} aria-hidden />
                          <SecondaryText>{`${count} ${t('count.member', { count })}`}</SecondaryText>
                        </Row>
                      </Membership>
                    )}
                  </Card>
                </Link>
                {shelf.access === 'owner' && (
                  <Menu>
                    <ShelfOptionsDropdown shelf={shelf} onOpenChange={(open) => setOpenMenu(open ? key : null)} />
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
