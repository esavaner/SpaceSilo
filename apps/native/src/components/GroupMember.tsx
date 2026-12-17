import type { GroupAccessLevel, UserSearchResponse } from '@repo/shared/common';
import {
  Avatar,
  Badge,
  Button,
  DropdownMenu,
  DropdownOption,
  Icon,
  Text,
  theme,
  useThemeColors,
} from '@repo/shared/native';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { groupAccessOptions } from '@/hooks/useGroupList';
import { ItemDetails, Row, SecondaryText, WrappingRow } from './layout';

const Member = styled(WrappingRow)`
  width: 100%;
  row-gap: ${theme.spacing[100]};
  padding-top: ${theme.spacing[300]};
  border-top-width: ${theme.borderWeight[25]};
  border-top-color: ${theme.colors.neutral.base};
  justify-content: space-between;
`;

const Person = styled(Row)`
  flex-grow: 1;
  flex-basis: 224px;
  max-width: 100%;
  min-width: 0;
`;

type Props = {
  user: Pick<UserSearchResponse, 'name' | 'email'>;
  access: GroupAccessLevel | 'owner';
  disabled?: boolean;
  onChange?: (access: GroupAccessLevel) => void;
  onRemove?: () => void;
  inviting?: boolean;
};

export function GroupMember({ user, access, disabled, onChange, onRemove, inviting }: Props) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const name = user.name || user.email;
  const label = access === 'owner' ? t('owner') : t(`files.access.${access}`);
  const accessLabel = t('groups.memberAccess', { name });
  return (
    <Member>
      <Person>
        <Avatar alt={name} size="sm" accessible={false} />
        <ItemDetails>
          <Text weight={700}>{name}</Text>
          {user.name && user.email ? <SecondaryText>{user.email}</SecondaryText> : null}
        </ItemDetails>
      </Person>
      {onChange && access !== 'owner' ? (
        <Row style={{ marginLeft: 'auto' }}>
          <DropdownMenu
            label={accessLabel}
            closeLabel={t('close')}
            trigger={({ isOpen, toggle, menuId }) => (
              <Button
                variant="tertiary"
                disabled={disabled}
                accessibilityLabel={`${accessLabel}, ${label}`}
                accessibilityState={{ expanded: isOpen }}
                aria-haspopup="menu"
                aria-expanded={isOpen}
                aria-controls={isOpen ? menuId : undefined}
                onPress={toggle}
              >
                {label}
                <Icon.ChevronDown size={16} aria-hidden />
              </Button>
            )}
          >
            {({ close, menuId }) => (
              <View nativeID={menuId} role="menu" style={{ minWidth: 180 }}>
                {groupAccessOptions(t).map((option) => (
                  <DropdownOption
                    key={option.value}
                    selected={access === option.value}
                    onPress={() => {
                      close();
                      if (option.value !== access) onChange(option.value);
                    }}
                  >
                    <Text.S style={{ flex: 1 }}>{option.label}</Text.S>
                    {access === option.value && <Icon.Check size={18} aria-hidden />}
                  </DropdownOption>
                ))}
              </View>
            )}
          </DropdownMenu>
          {onRemove && (
            <Button
              isIcon
              variant="tertiary"
              disabled={disabled}
              accessibilityLabel={t('groups.removeMember', { name })}
              onPress={onRemove}
            >
              {inviting ? (
                <Icon.X size={18} aria-hidden />
              ) : (
                <Icon.Trash size={18} color={colors.error.default} aria-hidden />
              )}
            </Button>
          )}
        </Row>
      ) : (
        <Badge style={{ alignSelf: 'center', marginLeft: 'auto' }} variant={access === 'owner' ? 'info' : 'neutral'}>
          {label}
        </Badge>
      )}
    </Member>
  );
}
