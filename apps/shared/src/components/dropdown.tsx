import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Dimensions,
  Platform,
  View,
  type KeyDownEvent,
  type ViewInstance,
  type PressableProps,
  type ViewProps,
} from 'react-native';
import styled, { css } from 'styled-components/native';
import { Icon, type LucideIcon } from '../assets/icons';
import { focusOutline, theme, useThemeColors } from '../config/theme';
import { Modal } from './modal';
import { Text } from './text';
import {
  menuOptionSelector,
  useControlId,
  usePressableInteraction,
  webGroupNavigation,
  webSpaceActivation,
} from './component-utils';

const Menu = styled.View`
  min-width: 150px;
  padding: ${theme.spacing[200]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.default};
  box-shadow: 0 4px 24px ${theme.colors.shadow.base};
  border: 1px solid ${theme.colors.surface.stronger};
  ${
    Platform.OS === 'web' &&
    css`
      max-height: min(560px, calc(100vh - 120px));
      overflow-y: auto;
    `
  }
`;

const DropdownOptionVisual = styled.Pressable<{
  $active: boolean;
  $selected?: boolean;
  $disabled?: boolean;
}>`
  flex-direction: row;
  min-height: 40px;
  align-items: center;
  gap: ${theme.spacing[400]};
  padding: ${theme.spacing[200]} ${theme.spacing[400]};
  border-radius: ${theme.radius[150]};
  background-color: ${({ $selected }) => ($selected ? theme.colors.surface.stronger : 'transparent')};
  opacity: ${({ $disabled }) => ($disabled ? 0.5 : 1)};
  cursor: ${({ $disabled }) => ($disabled ? 'not-allowed' : 'pointer')};
  ${focusOutline('-2px')}
  &:hover:not([aria-disabled='true']),
  &:active:not([aria-disabled='true']) {
    background-color: ${theme.colors.surface.medium};
  }
  ${({ $active, $disabled }) =>
    $active &&
    !$disabled &&
    css`
      background-color: ${theme.colors.surface.medium};
    `}
`;

type DropdownOptionProps = PressableProps & {
  selected?: boolean;
};

export const DropdownOption = forwardRef<ViewInstance, DropdownOptionProps>(
  ({ disabled, selected, role = 'menuitem', ...rest }, ref) => {
    const interaction = usePressableInteraction(!disabled, rest);

    const choice = role === 'menuitem' && selected !== undefined;
    return (
      <DropdownOptionVisual
        {...rest}
        ref={ref}
        role={choice ? ((Platform.OS === 'web' ? 'menuitemradio' : 'radio') as PressableProps['role']) : role}
        aria-checked={choice ? selected : rest['aria-checked']}
        aria-selected={role === 'option' ? selected : rest['aria-selected']}
        $selected={selected}
        $disabled={!!disabled}
        disabled={disabled}
        {...interaction}
        {...webSpaceActivation}
      />
    );
  }
);

DropdownOption.displayName = 'DropdownOption';

export type DropdownActionItem = {
  label: string;
  icon: LucideIcon;
  hint?: string;
  disabled?: boolean;
  destructive?: boolean;
  onPress: () => void;
};

const ActionDetails = styled.View`
  flex-shrink: 1;
  gap: ${theme.spacing[100]};
`;

export function DropdownAction({
  label,
  icon: ActionIcon,
  hint,
  disabled,
  destructive,
  onPress,
  closeAndRun,
}: DropdownActionItem & Pick<DropdownState, 'closeAndRun'>) {
  const { text } = useThemeColors();
  const color = disabled ? text.disabled : destructive ? text.error : text.default;
  return (
    <DropdownOption
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      disabled={disabled}
      style={hint ? { opacity: 1 } : undefined}
      onPress={(event) => {
        event.stopPropagation();
        closeAndRun(onPress);
      }}
    >
      <ActionIcon size={20} color={color} aria-hidden />
      <ActionDetails>
        <Text.S color={color}>{label}</Text.S>
        {hint ? <Text.Caption color={text.secondary}>{hint}</Text.Caption> : null}
      </ActionDetails>
    </DropdownOption>
  );
}

export function DropdownChoice({
  label,
  selected,
  selectedIcon,
  destructive,
  children,
  ...props
}: Omit<PressableProps, 'children'> & {
  label: string;
  selected: boolean;
  selectedIcon?: ReactNode;
  destructive?: boolean;
  children?: ReactNode;
}) {
  const { text } = useThemeColors();
  const color = destructive ? text.error : text.default;
  return (
    <DropdownOption {...props} accessibilityLabel={label} selected={selected}>
      {children ?? (
        <Text.S style={{ flex: 1 }} color={color}>
          {label}
        </Text.S>
      )}
      {selected && (selectedIcon ?? <Icon.Check size={20} color={color} aria-hidden />)}
    </DropdownOption>
  );
}

type DropdownMenuState = {
  isOpen: boolean;
  isMobile: boolean;
  toggle: () => void;
  close: () => void;
  menuId: string;
};

/** Desktop web uses an anchored top-layer popover; other platforms use the shared modal. */
export const DropdownMenu = ({
  trigger,
  children,
  label,
  closeLabel,
  onClose,
  style,
  matchTriggerWidth,
}: {
  trigger: (state: DropdownMenuState) => ReactNode;
  children: (state: DropdownMenuState) => ReactNode;
  label?: string;
  closeLabel: string;
  onClose?: () => void;
  style?: ViewProps['style'];
  matchTriggerWidth?: boolean;
}) => {
  const rootId = useControlId('dropdown');
  const menuId = `${rootId}-menu`;
  const anchorName = `--${rootId}`;
  const [presentation, setPresentation] = useState<{ isMobile: boolean; closing?: boolean } | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const isOpen = presentation !== null;
  const openAtEnd = useRef(false);

  const desktop = presentation?.isMobile === false;

  useLayoutEffect(() => {
    const popover = popoverRef.current;
    if (!popover) return;
    const root = document.getElementById(rootId);
    root?.style.setProperty('anchor-name', anchorName);
    popover.showPopover();
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      popover.animate(
        [
          { opacity: 0, transform: 'translateY(-4px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: 140, easing: 'ease-out' }
      );
    }
    const options = popover.querySelectorAll<HTMLElement>(menuOptionSelector);
    const initial = openAtEnd.current
      ? options[options.length - 1]
      : (popover.querySelector<HTMLElement>('input:not(:disabled):not([readonly])') ??
        popover.querySelector<HTMLElement>('[role="option"][aria-selected="true"]:not([aria-disabled="true"])'));
    (initial ?? options[0] ?? popover.querySelector<HTMLElement>('[tabindex="0"]') ?? popover).focus();
    return () => {
      popover.hidePopover();
      root?.style.removeProperty('anchor-name');
    };
  }, [isOpen, rootId, anchorName]);

  const finishClose = useCallback(
    (restoreFocus = true) => {
      openAtEnd.current = false;
      setPresentation(null);
      if (desktop && restoreFocus) {
        document.getElementById(rootId)?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
      }
      onClose?.();
    },
    [desktop, onClose, rootId]
  );
  // Mobile lets Modal play its exit animation; Modal calls finishClose when done.
  const close = () => {
    if (presentation?.isMobile) setPresentation({ isMobile: true, closing: true });
    else finishClose();
  };
  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLElement> | KeyDownEvent) => {
    if (!('key' in event)) return;
    if (
      isOpen ||
      (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches('[aria-haspopup]:not([aria-disabled="true"])')) return;
    event.preventDefault();
    openAtEnd.current = event.key === 'ArrowUp';
    target.click();
  };
  const toggle = () => {
    if (isOpen) close();
    else {
      setPresentation({
        isMobile:
          Platform.OS !== 'web' ||
          Dimensions.get('window').width <= theme.breakpointNumbers.sm ||
          !HTMLElement.prototype.showPopover ||
          !CSS.supports('top', 'anchor(bottom)'),
      });
    }
  };

  useEffect(() => {
    if (!desktop) return;
    const root = document.getElementById(rootId);
    const onOutside = (event: Event) => {
      if (event.target instanceof Node && !root?.contains(event.target)) finishClose(false);
    };
    // React Native Web closes its enclosing modal on Escape keyup.
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Tab' && document.activeElement === root?.querySelector('[aria-haspopup]')) {
        finishClose(false);
        return;
      }
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      finishClose();
    };
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('focusin', onOutside, true);
    document.addEventListener('keyup', onKeyUp, true);
    return () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('focusin', onOutside, true);
      document.removeEventListener('keyup', onKeyUp, true);
    };
  }, [desktop, finishClose, rootId]);

  const state = { isOpen, isMobile: presentation?.isMobile ?? Platform.OS !== 'web', toggle, close, menuId };

  return (
    <View nativeID={rootId} style={style} {...(Platform.OS === 'web' ? { onKeyDown: onTriggerKeyDown } : {})}>
      {trigger(state)}
      {isOpen &&
        (state.isMobile ? (
          <Modal
            {...webGroupNavigation('menu')}
            closeOverride={finishClose}
            closing={presentation.closing}
            title={label || undefined}
            closeLabel={closeLabel}
          >
            {children(state)}
          </Modal>
        ) : (
          <div
            ref={popoverRef}
            popover="manual"
            tabIndex={-1}
            style={{
              position: 'fixed',
              positionAnchor: anchorName,
              positionTryFallbacks: 'flip-block, flip-inline, flip-block flip-inline',
              top: 'anchor(bottom)',
              right: 'anchor(right)',
              bottom: 'auto',
              left: matchTriggerWidth ? 'anchor(left)' : 'auto',
              width: matchTriggerWidth ? 'auto' : undefined,
              margin: `${theme.spacing[200]} 0 0`,
              border: 0,
              padding: 0,
              background: 'transparent',
              overflow: 'visible',
            }}
          >
            <Menu {...webGroupNavigation('menu')}>{children(state)}</Menu>
          </div>
        ))}
    </View>
  );
};

type TriggerProps = {
  role: 'button';
  accessibilityLabel: string;
  'aria-expanded': boolean;
  'aria-haspopup': 'menu';
  'aria-controls'?: string;
  disabled?: boolean;
  onPress: () => void;
};

export type DropdownState = DropdownMenuState & {
  closeAndRun: (action: () => void) => void;
};

export const DropdownList = styled.View`
  gap: ${theme.spacing[100]};
`;

type DropdownProps = {
  children: (state: DropdownState) => ReactNode;
  trigger: (props: TriggerProps) => ReactNode;
  onClose?: () => void;
  label: string;
  closeLabel: string;
  disabled?: boolean;
  style?: ViewProps['style'];
};

export function Dropdown({ children, onClose, trigger, label, closeLabel, disabled, style }: DropdownProps) {
  // Native menu actions that launch another dialog must wait for the dismissal animation.
  const pendingAction = useRef<(() => void) | null>(null);
  return (
    <DropdownMenu
      label={label}
      closeLabel={closeLabel}
      onClose={() => {
        onClose?.();
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      style={style}
      trigger={({ isOpen, toggle, menuId }) =>
        trigger({
          role: 'button',
          accessibilityLabel: label,
          'aria-haspopup': 'menu',
          'aria-expanded': isOpen,
          'aria-controls': isOpen ? menuId : undefined,
          disabled,
          onPress: toggle,
        })
      }
    >
      {(state) => (
        <DropdownList
          nativeID={state.menuId}
          role="menu"
          accessibilityLabel={label}
          style={state.isMobile ? undefined : { minWidth: 224 }}
        >
          {children({
            ...state,
            closeAndRun: (action) => {
              pendingAction.current = action;
              state.close();
            },
          })}
        </DropdownList>
      )}
    </DropdownMenu>
  );
}
