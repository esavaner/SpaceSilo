import { getShelfKey, type ShelfListItem, type useShelfList } from '@/hooks/useShelfList';
import { useRequiredContext } from '@/hooks/useRequiredContext';
import { useServerContext } from '@/providers/ServerProvider';
import { appendToGroup } from '@repo/shared/common';
import { shelfLabel } from '@/utils/shelf-transfers';
import { shelfOption } from '../ShelfBadge';
import { createContext, Fragment, type ReactNode } from 'react';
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
  type DropdownState,
  type LucideIcon,
  useThemeColors,
} from '@repo/shared/native';

export type LabelledOption<T extends string> = { label: string; value: T };

const MenuContext = createContext<DropdownState | null>(null);
const usePageMenu = () => useRequiredContext(MenuContext, 'PageOptionsDropdown');

export type PageOptionsShelfFilter = Pick<
  ReturnType<typeof useShelfList>,
  'shelves' | 'isShelfIncluded' | 'handleToggleIncludedShelf'
>;

type Props = {
  children?: ReactNode;
  disabled?: boolean;
  shelfFilter?: PageOptionsShelfFilter;
  label: string;
  kind?: 'filter' | 'add' | 'actions' | 'overflow';
  active?: boolean;
  compact?: boolean;
};

const PageOptionsContent = styled.View`
  min-width: 224px;
  gap: ${theme.spacing[100]};
`;

const PageOptionsSection = styled.View`
  gap: ${theme.spacing[100]};
`;

export const PageOptionsSeparator = styled.View`
  height: ${theme.spacing[200]};
`;

const PageOptionsLabel = styled(Text.S)`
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
  selectedIcon = <Icon.Check size={18} aria-hidden />,
}: {
  label: string;
  options: LabelledOption<T>[];
  value: T;
  onChange: (value: T) => void;
  selectedIcon?: ReactNode;
}) {
  const { close } = usePageMenu();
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

export function MenuSwitch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const { closeAndRun } = usePageMenu();
  return (
    <PageOptionsSection>
      <Switch label={label} checked={checked} onValueChange={(value) => closeAndRun(() => onChange(value))} />
    </PageOptionsSection>
  );
}

const ShelfFilterSection = ({ list }: { list: PageOptionsShelfFilter }) => {
  const { shelves, isShelfIncluded, handleToggleIncludedShelf } = list;
  const { allServers } = useServerContext();
  const { t } = useTranslation();
  const colors = useThemeColors();
  const serverShelves = new Map<string, ShelfListItem[]>();
  for (const shelf of shelves) appendToGroup(serverShelves, shelf.serverId, shelf);

  return (
    <PageOptionsSection>
      <PageOptionsLabel>{t('shelves.included')}</PageOptionsLabel>
      {[...serverShelves].map(([serverId, items]) => (
        <Fragment key={serverId}>
          <ServerLabel color={colors.text.secondary}>
            {allServers.find((server) => server.id === serverId)?.label ?? t('connections.current')}
          </ServerLabel>
          {items.map((shelf) => {
            const { value, label, content } = shelfOption(shelf, getShelfKey(shelf), shelfLabel(shelf, items));
            return (
              <SwitchWrapper key={value}>
                <Switch
                  label={label}
                  checked={isShelfIncluded(shelf)}
                  onValueChange={() => handleToggleIncludedShelf(shelf)}
                  reverse
                >
                  {content}
                </Switch>
              </SwitchWrapper>
            );
          })}
        </Fragment>
      ))}
      {!shelves.length && <Text color={colors.text.secondary}>{t('shelves.none')}</Text>}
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
  const { closeAndRun } = usePageMenu();
  const colors = useThemeColors();
  const color = disabled ? colors.text.disabled : destructive ? colors.text.error : colors.text.default;
  return (
    <DropdownOption
      disabled={disabled}
      onPress={() => closeAndRun(onPress)}
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      style={hint ? { minHeight: 40, opacity: 1 } : { minHeight: 40 }}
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
  shelfFilter,
  label,
  kind = 'filter',
  active,
  compact,
}: Props) => {
  const { t } = useTranslation();
  const small = useWindowDimensions().width < theme.breakpointNumbers.sm || compact;
  const showLabel = kind === 'actions' || ((kind === 'add' || kind === 'filter') && !small) || Platform.isTV;
  const filtered = active || shelfFilter?.shelves.some((shelf) => !shelfFilter.isShelfIncluded(shelf));
  const TriggerIcon = kind === 'add' ? Icon.Plus : kind === 'filter' ? Icon.Filter : Icon.Ellipsis;

  return (
    <Dropdown
      label={label}
      style={{ alignSelf: 'center' }}
      closeLabel={t('close')}
      disabled={disabled}
      trigger={(props) => (
        <Button
          {...props}
          isIcon={!showLabel}
          variant={kind === 'add' || filtered ? 'primary' : 'tertiary'}
          size="large"
          title={label}
        >
          <TriggerIcon size={20} aria-hidden />
          {showLabel && label}
        </Button>
      )}
    >
      {(state) => (
        <PageOptionsContent>
          <MenuContext value={state}>{children}</MenuContext>
          {shelfFilter && children && <PageOptionsSeparator />}
          {shelfFilter && <ShelfFilterSection list={shelfFilter} />}
        </PageOptionsContent>
      )}
    </Dropdown>
  );
};
