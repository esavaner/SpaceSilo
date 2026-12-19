import { getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import { groupLabel } from '@/utils/group-transfers';
import { groupOption } from '../GroupBadge';
import { Fragment, useRef, type ReactNode } from 'react';
import { Platform, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import {
  Button,
  Dropdown,
  DropdownOption,
  Icon,
  Switch,
  Text,
  theme,
  type DropdownMenuState,
  type LucideIcon,
  useThemeColors,
} from '@repo/shared/native';

export type LabelledOption<T extends string> = { label: string; value: T };

export type PageOptionsGroupFilter = {
  groups: GroupListItem[];
  servers: { id: string; label: string }[];
  isGroupIncluded: (group: GroupListItem) => boolean;
  handleToggleIncludedGroup: (group: GroupListItem) => void;
};

type Props = {
  children?: ReactNode | ((state: PageOptionsDropdownState) => ReactNode);
  disabled?: boolean;
  groupFilter?: PageOptionsGroupFilter;
  label?: string;
  kind?: 'filter' | 'add' | 'actions' | 'overflow';
  active?: boolean;
  compact?: boolean;
};

export type PageOptionsDropdownState = DropdownMenuState & {
  closeAndRun: (action: () => void) => void;
};

export const PageOptionsContent = styled.View`
  min-width: 224px;
  gap: ${theme.spacing[100]};
`;

export const PageOptionsSection = styled.View`
  gap: ${theme.spacing[100]};
`;

export const PageOptionsSeparator = styled.View`
  height: ${theme.borderWeight[25]};
  margin-bottom: ${theme.spacing[200]};
  background-color: ${theme.colors.neutral.base};
`;

export const PageOptionsLabel = styled(Text.S)`
  font-size: 0.75rem;
  font-weight: 700;
  padding: 0 ${theme.spacing[50]};
  color: ${theme.colors.text.assistive};
`;

const ServerLabel = styled(Text.L)`
  padding: 0 ${theme.spacing[200]};
`;

const SwitchWrapper = styled.View`
  padding: 0 ${theme.spacing[400]} ${theme.spacing[100]};
`;

export function OptionSection<T extends string>({
  label,
  options,
  value,
  onChange,
  close,
  selectedIcon = <Icon.Check size={18} aria-hidden />,
}: {
  label: string;
  options: LabelledOption<T>[];
  value: T;
  onChange: (value: T) => void;
  close: () => void;
  selectedIcon?: ReactNode;
}) {
  return (
    <PageOptionsSection>
      <PageOptionsLabel>{label}</PageOptionsLabel>
      {options.map((option) => (
        <DropdownOption
          key={option.value}
          selected={option.value === value}
          onPress={() => {
            onChange(option.value);
            close();
          }}
        >
          <Text.S style={{ flex: 1 }}>{option.label}</Text.S>
          {option.value === value ? selectedIcon : null}
        </DropdownOption>
      ))}
    </PageOptionsSection>
  );
}

const GroupFilterSection = ({
  groups,
  servers,
  isGroupIncluded,
  handleToggleIncludedGroup,
}: PageOptionsGroupFilter) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const serverGroups = new Map<string, GroupListItem[]>();
  for (const group of groups) {
    const items = serverGroups.get(group.serverId);
    if (items) items.push(group);
    else serverGroups.set(group.serverId, [group]);
  }

  return (
    <PageOptionsSection>
      <PageOptionsLabel>{t('groups.included')}</PageOptionsLabel>
      {[...serverGroups].map(([serverId, items]) => (
        <Fragment key={serverId}>
          <ServerLabel color={colors.text.secondary}>
            {servers.find((server) => server.id === serverId)?.label ?? t('connections.current')}
          </ServerLabel>
          {items.map((group) => {
            const { value, label, content } = groupOption(group, getGroupKey(group), groupLabel(group, items));
            return (
              <SwitchWrapper key={value}>
                <Switch
                  label={label}
                  checked={isGroupIncluded(group)}
                  onValueChange={() => handleToggleIncludedGroup(group)}
                  reverse
                >
                  {content}
                </Switch>
              </SwitchWrapper>
            );
          })}
        </Fragment>
      ))}
      {!groups.length && <Text color={colors.text.secondary}>{t('groups.none')}</Text>}
    </PageOptionsSection>
  );
};

export function MenuAction({
  label,
  hint,
  icon: ActionIcon,
  onPress,
  disabled,
  destructive,
}: {
  label: string;
  hint?: string;
  icon: LucideIcon;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  const colors = useThemeColors();
  const color = disabled ? colors.text.disabled : destructive ? colors.text.error : colors.text.default;
  return (
    <DropdownOption
      disabled={disabled}
      onPress={onPress}
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      style={hint ? { minHeight: 46, opacity: 1 } : { minHeight: 46 }}
    >
      <ActionIcon size={20} color={color} aria-hidden />
      <PageOptionsSection style={{ flexShrink: 1 }}>
        <Text.S color={color}>{label}</Text.S>
        {hint ? <Text.Caption color={colors.text.secondary}>{hint}</Text.Caption> : null}
      </PageOptionsSection>
    </DropdownOption>
  );
}

export const PageOptionsDropdown = ({
  children,
  disabled,
  groupFilter,
  label,
  kind = 'filter',
  active,
  compact,
}: Props) => {
  const { t } = useTranslation();
  const menuLabel = label ?? t('options');
  const small = useWindowDimensions().width < theme.breakpointNumbers.sm || compact;
  const showLabel = kind === 'actions' || ((kind === 'add' || kind === 'filter') && !small) || Platform.isTV;
  const filtered = active || groupFilter?.groups.some((group) => !groupFilter.isGroupIncluded(group));
  const TriggerIcon = kind === 'add' ? Icon.Plus : kind === 'filter' ? Icon.Filter : Icon.Ellipsis;
  const pendingAction = useRef<(() => void) | null>(null);

  return (
    <Dropdown
      label={menuLabel}
      style={{ alignSelf: 'center' }}
      closeLabel={t('close')}
      disabled={disabled}
      onClose={() => {
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      trigger={(props) => (
        <Button
          {...props}
          isIcon={!showLabel}
          variant={kind === 'add' || filtered ? 'primary' : 'tertiary'}
          size="large"
          title={menuLabel}
        >
          <TriggerIcon size={20} aria-hidden />
          {showLabel && menuLabel}
        </Button>
      )}
    >
      {(state) => {
        const content =
          typeof children === 'function'
            ? children({
                ...state,
                closeAndRun: (action) => {
                  pendingAction.current = action;
                  state.close();
                },
              })
            : children;

        return (
          <PageOptionsContent>
            <Fragment key="options">{content}</Fragment>
            {groupFilter ? (
              <Fragment key="groups">
                {content && <PageOptionsSeparator />}
                <GroupFilterSection {...groupFilter} />
              </Fragment>
            ) : null}
          </PageOptionsContent>
        );
      }}
    </Dropdown>
  );
};
