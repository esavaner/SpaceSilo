import { getGroupKey, type GroupListItem } from '@/hooks/useGroupList';
import { Fragment, useRef, type ReactNode } from 'react';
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
};

export type PageOptionsDropdownState = DropdownMenuState & {
  closeAndRun: (action: () => void) => void;
};

export const PageOptionsContent = styled.View`
  min-width: 260px;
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
      <PageOptionsLabel>{t('includedGroups')}</PageOptionsLabel>
      {[...serverGroups].map(([serverId, items]) => (
        <Fragment key={serverId}>
          <ServerLabel color={colors.text.secondary}>
            {servers.find((server) => server.id === serverId)?.label ?? t('common.messages.connectedServer')}
          </ServerLabel>
          {items.map((group) => (
            <SwitchWrapper key={getGroupKey(group)}>
              <Switch
                label={group.name}
                checked={isGroupIncluded(group)}
                onValueChange={() => handleToggleIncludedGroup(group)}
                reverse
              />
            </SwitchWrapper>
          ))}
        </Fragment>
      ))}
      {!groups.length && <Text color={colors.text.secondary}>{t('noGroupsAvailable')}</Text>}
    </PageOptionsSection>
  );
};

export const PageOptionsDropdown = ({ children, disabled, groupFilter, label }: Props) => {
  const { t } = useTranslation();
  const menuLabel = label ?? t('common.labels.options');
  const pendingAction = useRef<(() => void) | null>(null);

  return (
    <Dropdown
      label={menuLabel}
      closeLabel={t('close')}
      disabled={disabled}
      onClose={() => {
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      trigger={(props) => (
        <Button {...props} variant="tertiary">
          <Icon.Filter size={20} aria-hidden />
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
            {content}
            {groupFilter ? (
              <>
                <PageOptionsSeparator />
                <GroupFilterSection {...groupFilter} />
              </>
            ) : null}
          </PageOptionsContent>
        );
      }}
    </Dropdown>
  );
};
