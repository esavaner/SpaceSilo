import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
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
import { outlineOffset, theme } from '../config/theme';
import { Text } from './text';
import { Modal, ModalTitle } from './modal';
import {
  menuOptionSelector,
  pressableFocus,
  useNativeInteraction,
  webGroupNavigation,
  webSpaceActivation,
} from './component-utils';

export type DropdownItem =
  | {
      label: ReactNode;
      onClick: () => void;
      icon?: ReactNode;
      color?: string;
      disabled?: boolean;
    }
  | undefined;

const Menu = styled.View`
  min-width: 150px;
  padding: ${theme.spacing[200]};
  border: 1px solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.weak};
  box-shadow: 0 4px 24px ${theme.colors.shadow.base};
  ${
    Platform.OS === 'web' &&
    css`
      max-height: min(560px, calc(100vh - 120px));
      overflow-y: auto;
    `
  }
`;

const TriggerVisual = styled.Pressable<{ $disabled?: boolean; $isActive: boolean }>`
  align-self: flex-start;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  opacity: ${({ $disabled }) => ($disabled ? 0.5 : 1)};
  cursor: ${({ $disabled }) => ($disabled ? 'not-allowed' : 'pointer')};
  border-radius: ${theme.radius[150]};
  &:focus-visible:not([aria-disabled='true']) {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('2px')}
  }
  ${({ $isActive, $disabled }) =>
    $isActive &&
    !$disabled &&
    css`
      background-color: ${theme.colors.surface.medium};
    `}
`;

const DropdownOptionVisual = styled.Pressable<{
  $active: boolean;
  $selected?: boolean;
  $disabled?: boolean;
}>`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[400]};
  padding: ${theme.spacing[200]} ${theme.spacing[400]};
  border-radius: ${theme.radius[150]};
  background-color: ${({ $selected }) => ($selected ? theme.colors.surface.stronger : 'transparent')};
  opacity: ${({ $disabled }) => ($disabled ? 0.5 : 1)};
  cursor: ${({ $disabled }) => ($disabled ? 'not-allowed' : 'pointer')};
  &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('-2px')}
  }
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
  ({ disabled, selected, role = 'menuitem', onBlur, onFocus, onPressIn, onPressOut, ...rest }, ref) => {
    const { isActive, ...interactionHandlers } = useNativeInteraction({ onBlur, onFocus, onPressIn, onPressOut });

    const choice = role === 'menuitem' && selected !== undefined;
    return (
      <DropdownOptionVisual
        {...rest}
        ref={ref}
        role={choice ? ((Platform.OS === 'web' ? 'menuitemradio' : 'radio') as PressableProps['role']) : role}
        aria-checked={choice ? selected : rest['aria-checked']}
        aria-selected={role === 'option' ? selected : rest['aria-selected']}
        $selected={selected}
        $active={isActive}
        $disabled={!!disabled}
        disabled={disabled}
        {...pressableFocus(!disabled, rest)}
        {...interactionHandlers}
        {...webSpaceActivation}
      />
    );
  }
);

DropdownOption.displayName = 'DropdownOption';

const ItemIcon = styled.View<{ $color?: string }>`
  ${({ $color }) => $color && `color: ${$color};`}
`;

export type DropdownMenuState = {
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
  closeLabel?: string;
  onClose?: () => void;
  style?: ViewProps['style'];
  matchTriggerWidth?: boolean;
}) => {
  const rootId = `dropdown-${useId().replace(/:/g, '')}`;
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
            accessibilityLabel={label}
            closeLabel={closeLabel}
          >
            {label && <ModalTitle>{label}</ModalTitle>}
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

export type DropdownTriggerProps = Pick<
  PressableProps,
  'role' | 'accessibilityLabel' | 'aria-expanded' | 'disabled' | 'onPress' | 'children'
> & {
  'aria-haspopup': 'menu';
  'aria-controls'?: string;
};

const DropdownTrigger = (props: DropdownTriggerProps) => {
  const { isActive, ...interactionHandlers } = useNativeInteraction({});
  return (
    <TriggerVisual
      {...props}
      $isActive={isActive}
      $disabled={!!props.disabled}
      focusable={!props.disabled}
      {...interactionHandlers}
    />
  );
};

export type DropdownProps = {
  items?: DropdownItem[];
  children?: ReactNode | ((state: DropdownMenuState) => ReactNode);
  onClose?: () => void;
  onSelect?: (data: ReactNode) => void;
  trigger?: ReactNode | ((props: DropdownTriggerProps) => ReactNode);
  label?: string;
  closeLabel?: string;
  disabled?: boolean;
  style?: ViewProps['style'];
};

export const Dropdown = ({
  items,
  children,
  onClose,
  onSelect,
  trigger,
  label,
  closeLabel,
  disabled,
  style,
}: DropdownProps) => (
  <DropdownMenu
    label={label}
    closeLabel={closeLabel}
    onClose={onClose}
    style={[{ alignSelf: 'flex-start' }, style]}
    trigger={({ isOpen, toggle, menuId }) => {
      const triggerProps: DropdownTriggerProps = {
        role: 'button',
        accessibilityLabel: label,
        'aria-haspopup': 'menu',
        'aria-expanded': isOpen,
        'aria-controls': isOpen ? menuId : undefined,
        disabled,
        onPress: toggle,
      };
      return typeof trigger === 'function' ? (
        trigger(triggerProps)
      ) : (
        <DropdownTrigger {...triggerProps}>
          {trigger ?? (
            <Text.H3 role="presentation" aria-hidden>
              {'\u22EE'}
            </Text.H3>
          )}
        </DropdownTrigger>
      );
    }}
  >
    {(state) => (
      <View nativeID={state.menuId} role="menu" accessibilityLabel={label}>
        {children !== undefined
          ? typeof children === 'function'
            ? children(state)
            : children
          : items?.map(
              (item, index) =>
                item && (
                  <DropdownOption
                    key={index}
                    disabled={item.disabled}
                    tabIndex={state.isMobile ? undefined : -1}
                    hasTVPreferredFocus={
                      Platform.isTV && index === items.findIndex((candidate) => candidate && !candidate.disabled)
                    }
                    onPress={() => {
                      state.close();
                      item.onClick();
                      onSelect?.(item.label);
                    }}
                  >
                    {item.icon && <ItemIcon $color={item.color}>{item.icon}</ItemIcon>}
                    <Text.S color={item.color ?? theme.colors.text.default}>{item.label}</Text.S>
                  </DropdownOption>
                )
            )}
      </View>
    )}
  </DropdownMenu>
);
