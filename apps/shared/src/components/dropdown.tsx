import { forwardRef, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Dimensions, Platform, View, type PressableProps, type ViewProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { outlineOffset, theme } from '../config/theme';
import { Text } from './text';
import { Modal, ModalTitle } from './modal';
import { useNativeInteraction, webSpaceActivation } from './component-utils';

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
  border: 1px solid ${theme.colors.border.default};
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
    outline: 2px solid ${theme.colors.border.input.active};
    ${outlineOffset('2px')}
  }
  ${({ $isActive, $disabled }) =>
    $isActive &&
    !$disabled &&
    Platform.OS !== 'web' &&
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
  &:hover:not([aria-disabled='true']),
  &:focus-visible:not([aria-disabled='true']) {
    background-color: ${theme.colors.surface.medium};
    outline: none;
  }
  &:active:not([aria-disabled='true']) {
    background-color: ${theme.colors.surface.medium};
  }
  ${({ $active, $disabled }) =>
    $active &&
    !$disabled &&
    Platform.OS !== 'web' &&
    css`
      background-color: ${theme.colors.surface.medium};
    `}
`;

type DropdownOptionProps = PressableProps & {
  $selected?: boolean;
  $disabled?: boolean;
};

export const DropdownOption = forwardRef<View, DropdownOptionProps>(
  ({ $disabled, disabled, onBlur, onFocus, onPressIn, onPressOut, accessibilityState, ...rest }, ref) => {
    const { isActive, ...interactionHandlers } = useNativeInteraction({ onBlur, onFocus, onPressIn, onPressOut });
    const isDisabled = !!disabled || !!$disabled;

    return (
      <DropdownOptionVisual
        {...rest}
        ref={ref}
        $active={isActive}
        $disabled={isDisabled}
        disabled={isDisabled}
        focusable={!isDisabled}
        accessibilityState={{ ...accessibilityState, disabled: isDisabled }}
        {...interactionHandlers}
        {...webSpaceActivation}
      />
    );
  }
);

DropdownOption.displayName = 'DropdownOption';

// Web lucide icons use currentColor; native callers still pass `color` explicitly.
const ItemIcon = styled.View<{ $color?: string }>`
  color: ${({ $color }) => $color ?? theme.colors.text.default};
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
  const onCloseRef = useRef(onClose);
  const popoverRef = useRef<HTMLDivElement>(null);
  const isOpen = presentation !== null;

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    const popover = popoverRef.current;
    if (!popover) return;
    const root = document.getElementById(rootId);
    root?.style.setProperty('anchor-name', anchorName);
    popover.showPopover();
    return () => {
      popover.hidePopover();
      root?.style.removeProperty('anchor-name');
    };
  }, [isOpen, rootId, anchorName]);

  const finishClose = () => {
    setPresentation(null);
    onCloseRef.current?.();
    if (Platform.OS === 'web' && presentation && !presentation.isMobile) {
      document.getElementById(rootId)?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
    }
  };
  // Mobile lets Modal play its exit animation; Modal calls finishClose when done.
  const close = () => {
    if (presentation?.isMobile) setPresentation({ isMobile: true, closing: true });
    else finishClose();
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
    if (Platform.OS !== 'web' || !presentation || presentation.isMobile) return;
    const root = document.getElementById(rootId);
    const dismiss = () => {
      setPresentation(null);
      onCloseRef.current?.();
    };
    const onOutsidePress = (event: PointerEvent) => {
      if (event.target instanceof Node && !root?.contains(event.target)) dismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
        root?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
        return;
      }
      if (!root?.contains(document.activeElement)) return;
      const options = Array.from(
        root.querySelectorAll<HTMLElement>(
          '[role="option"]:not([aria-disabled="true"]), [role="menuitem"]:not([aria-disabled="true"])'
        )
      );
      if (!options.length) return;
      const index = options.findIndex((option) => option === document.activeElement);
      let nextIndex: number;
      if (event.key === 'ArrowDown') nextIndex = (index + 1) % options.length;
      else if (event.key === 'ArrowUp') nextIndex = index <= 0 ? options.length - 1 : index - 1;
      else if (index >= 0 && event.key === 'Home') nextIndex = 0;
      else if (index >= 0 && event.key === 'End') nextIndex = options.length - 1;
      else return;
      event.preventDefault();
      options[nextIndex]?.focus();
    };
    document.addEventListener('pointerdown', onOutsidePress, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onOutsidePress, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [presentation, rootId]);

  const state = { isOpen, isMobile: presentation?.isMobile ?? Platform.OS !== 'web', toggle, close, menuId };

  return (
    <View nativeID={rootId} style={style}>
      {trigger(state)}
      {isOpen &&
        (state.isMobile ? (
          <Modal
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
            style={{
              // Let React autofocus the search input before the layout effect shows the popover.
              display: 'block',
              position: 'fixed',
              positionAnchor: anchorName,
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
            <Menu>{children(state)}</Menu>
          </div>
        ))}
    </View>
  );
};

export type DropdownTriggerProps = PressableProps & {
  'aria-haspopup': 'menu';
  'aria-controls'?: string;
};

const DropdownTrigger = ({
  $disabled,
  onBlur,
  onFocus,
  onPressIn,
  onPressOut,
  ...rest
}: DropdownTriggerProps & { $disabled?: boolean }) => {
  const { isActive, ...interactionHandlers } = useNativeInteraction({ onBlur, onFocus, onPressIn, onPressOut });
  return (
    <TriggerVisual
      {...rest}
      $isActive={isActive}
      $disabled={$disabled}
      focusable={!rest.disabled}
      {...interactionHandlers}
      {...webSpaceActivation}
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
        accessibilityRole: 'button',
        accessibilityLabel: label,
        accessibilityState: { expanded: isOpen, disabled },
        'aria-haspopup': 'menu',
        'aria-expanded': isOpen,
        'aria-controls': isOpen ? menuId : undefined,
        disabled,
        onPress: toggle,
        hasTVPreferredFocus: Platform.isTV && !isOpen,
      };
      return typeof trigger === 'function' ? (
        trigger(triggerProps)
      ) : (
        <DropdownTrigger {...triggerProps} $disabled={disabled}>
          {trigger ?? <Text.H3>{'\u22EE'}</Text.H3>}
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
                    role="menuitem"
                    disabled={item.disabled}
                    $disabled={item.disabled}
                    accessibilityState={{ disabled: item.disabled }}
                    hasTVPreferredFocus={
                      Platform.isTV && index === items?.findIndex((candidate) => candidate && !candidate.disabled)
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
