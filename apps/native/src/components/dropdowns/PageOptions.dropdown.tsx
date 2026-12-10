import { Fragment, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import {
  Button,
  Dropdown,
  Icon,
  Switch,
  Text,
  theme,
  type DropdownMenuState,
  useThemeColors,
} from '@repo/shared/native';

export type PageOptionsGroupOption = {
  key: string;
  label: string;
  serverId: string;
  serverLabel: string;
};

export type PageOptionsGroupFilter = {
  options: PageOptionsGroupOption[];
  includedKeys: string[];
  includeLabel: string;
  emptyLabel: string;
  onToggleIncluded: (key: string) => void;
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
  background-color: ${theme.colors.border.default};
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

const GroupFilterSection = ({
  options,
  includedKeys,
  includeLabel,
  emptyLabel,
  onToggleIncluded,
}: PageOptionsGroupFilter) => {
  const colors = useThemeColors();
  const includedKeySet = new Set(includedKeys);
  const serverGroups = new Map<string, { id: string; label: string; options: PageOptionsGroupOption[] }>();

  for (const option of options) {
    let serverGroup = serverGroups.get(option.serverId);

    if (!serverGroup) {
      serverGroup = { id: option.serverId, label: option.serverLabel, options: [] };
      serverGroups.set(option.serverId, serverGroup);
    }

    serverGroup.options.push(option);
  }

  return (
    <PageOptionsSection>
      <PageOptionsLabel>{includeLabel}</PageOptionsLabel>
      {options.length > 0 ? (
        <>
          {[...serverGroups.values()].map((serverGroup, index) => (
            <Fragment key={serverGroup.id + index}>
              <ServerLabel color={colors.text.secondary}>{serverGroup.label}</ServerLabel>
              {serverGroup.options.map((option, keyIndex) => (
                <SwitchWrapper key={option.key + keyIndex}>
                  <Switch
                    label={option.label}
                    checked={includedKeySet.has(option.key)}
                    onValueChange={() => onToggleIncluded(option.key)}
                    reverse
                  />
                </SwitchWrapper>
              ))}
            </Fragment>
          ))}
        </>
      ) : (
        <Text color={colors.text.secondary}>{emptyLabel}</Text>
      )}
    </PageOptionsSection>
  );
};

export const PageOptionsDropdown = ({ children, disabled, groupFilter, label }: Props) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const menuLabel = label ?? t('common.labels.options');
  const pendingAction = useRef<(() => void) | null>(null);

  return (
    <Dropdown
      label={menuLabel}
      closeLabel={t('common.actions.close')}
      disabled={disabled}
      onClose={() => {
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      trigger={(props) => (
        <Button {...props} variant="tertiary">
          <Icon.EllipsisVertical size={20} color={colors.text.default} aria-hidden />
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
