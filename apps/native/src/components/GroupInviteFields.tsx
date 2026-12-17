import type { GroupAccessLevel, UserSearchResponse } from '@repo/shared/common';
import { Avatar, Button, DropdownMenu, Icon, Input, ListRow, useThemeColors } from '@repo/shared/native';
import { useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useUserSearch } from '@/hooks/useUserSearch';
import { GroupMember } from './GroupMember';
import { SecondaryText, Section } from './layout';

export type Invitee = UserSearchResponse & { access: GroupAccessLevel };
export const inviteMembers = (selected: Invitee[]) => selected.map(({ id, access }) => ({ userId: id, access }));

type Props = {
  serverId: string;
  excluded: string[];
  selected: Invitee[];
  onChange: (selected: Invitee[]) => void;
  disabled: boolean;
};

export function GroupInviteFields({ serverId, excluded, selected, onChange, disabled }: Props) {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const colors = useThemeColors();
  const { query, results, isSearchLoading, searchError, searchUsers } = useUserSearch(serverId);
  const available = results.filter(
    (user) => !excluded.includes(user.id) && !selected.some((member) => member.id === user.id)
  );

  return (
    <Section>
      <SecondaryText>{t('invites.help')}</SecondaryText>
      <DropdownMenu
        label={t('invites.search')}
        closeLabel={t('close')}
        matchTriggerWidth
        onClose={() => searchUsers('')}
        trigger={({ toggle, isOpen, menuId }) => (
          <Button
            variant="tertiary"
            disabled={disabled}
            aria-expanded={isOpen}
            aria-haspopup="dialog"
            aria-controls={isOpen ? menuId : undefined}
            onPress={toggle}
          >
            <Icon.Search size={18} aria-hidden />
            {t('invites.searchHint')}
          </Button>
        )}
      >
        {({ close, menuId, isMobile }) => (
          <Section
            nativeID={menuId}
            role={isMobile ? undefined : 'dialog'}
            accessibilityLabel={t('invites.search')}
            style={isMobile ? { minHeight: height * 0.62 } : { padding: 8, minWidth: 280 }}
          >
            <Input
              autoFocus
              hideLabel
              label={t('invites.search')}
              placeholder={t('invites.nameOrEmail')}
              value={query}
              onChangeText={searchUsers}
              disabled={disabled}
              autoCapitalize="none"
              autoCorrect={false}
              leftIcon={<Icon.Search size={16} color={colors.text.secondary} aria-hidden />}
            />
            {query.trim() && (searchError || isSearchLoading || !available.length) ? (
              <SecondaryText>
                {t(searchError ? 'genericError' : isSearchLoading ? 'loading' : 'invites.empty')}
              </SecondaryText>
            ) : null}
            {available.map((user) => (
              <ListRow
                key={user.id}
                bordered={false}
                leading={<Avatar size="sm" alt={user.name || user.email} accessible={false} />}
                title={user.name || user.email}
                description={user.name ? user.email : undefined}
                trailing={<Icon.Plus color={colors.primary.default} size={20} aria-hidden />}
                disabled={disabled}
                onPress={() => {
                  onChange([...selected, { ...user, access: 'edit' }]);
                  close();
                }}
              />
            ))}
          </Section>
        )}
      </DropdownMenu>
      {selected.map((member) => (
        <GroupMember
          key={member.id}
          user={member}
          access={member.access}
          inviting
          disabled={disabled}
          onChange={(access) => onChange(selected.map((item) => (item.id === member.id ? { ...item, access } : item)))}
          onRemove={() => onChange(selected.filter((item) => item.id !== member.id))}
        />
      ))}
    </Section>
  );
}
