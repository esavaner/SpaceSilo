import { Children, isValidElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal as NativeModal,
  Platform,
  View,
  useWindowDimensions,
  type ViewProps,
} from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import styled, { css } from 'styled-components/native';
import { Icon } from '../assets/icons';
import { ModalContext } from '../context/modal-provider';
import { theme, useThemeMode } from '../config/theme';
import { Button } from './button';
import { Text } from './text';
import { ModalRegion, useWebScrollLock } from './component-utils';
import { ModalBackdrop, overlayModalProps } from './modal-backdrop';

type StyledProps = {
  $drawer: boolean;
};

const Wrapper = styled(KeyboardAvoidingView)`
  flex: 1;
`;

const ModalCard = styled.View<StyledProps>`
  flex-shrink: 1;
  max-height: 100%;
  background-color: ${theme.colors.surface.weak};
  border: 1px solid ${theme.colors.surface.stronger};
  width: 100%;
  border-radius: ${theme.radius[400]};
  overflow: hidden;

  ${({ $drawer }) =>
    $drawer &&
    css`
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
    `}
`;

const Header = styled.View`
  flex-direction: row;
  align-items: flex-start;
  justify-content: flex-end;
  gap: ${theme.spacing[200]};
`;

const ModalBody = styled.ScrollView<{ $scheme: 'dark' | 'light' }>`
  flex-grow: 0;
  flex-shrink: 1;
  ${
    Platform.OS === 'web' &&
    css<{ $scheme: 'dark' | 'light' }>`
      color-scheme: ${({ $scheme }) => $scheme};
      scrollbar-color: ${theme.colors.surface.darker} transparent;
      overscroll-behavior: contain;
    `
  }
`;

type ModalProps = ViewProps & {
  /** Use for editors, multi-column forms and detailed lists. */
  size?: 'standard' | 'wide';
  /** Visible heading and default accessible name. */
  title?: string;
  /** Summary between the title and the scrolling body. */
  pinnedHeader?: ReactNode;
  /** Keep paginated dialogs at a stable height and reset only the list when the page changes. */
  page?: number;
  closeOverride?: () => void;
  /** With closeOverride: start the exit animation from outside; closeOverride runs when it ends. */
  closing?: boolean;
  onRequestClose?: () => void;
  /** Pass a translated label, e.g. t('close'). */
  closeLabel?: string;
  disableClickOutside?: boolean;
};

export const Modal = ({
  children,
  size,
  title,
  pinnedHeader,
  page,
  style,
  closeOverride,
  closing,
  onRequestClose,
  closeLabel = 'Close modal',
  disableClickOutside,
  accessibilityLabel,
  'aria-label': ariaLabel,
  'aria-labelledby': labelledBy,
  ...props
}: ModalProps) => {
  const context = useContext(ModalContext);
  useWebScrollLock();
  const { width, height } = useWindowDimensions();
  const { scheme } = useThemeMode();
  const insets = useSafeAreaInsets();
  const progress = useSharedValue(0);
  const onClosedRef = useRef(closeOverride ?? context?.completeClose);
  const [isShown, setIsShown] = useState(false);
  const [cardHeight, setCardHeight] = useState(0);
  const [locallyClosing, setLocallyClosing] = useState(false);
  const isClosing = closeOverride ? locallyClosing || !!closing : !!context?.isClosing;
  const [availableHeight, setAvailableHeight] = useState(height);
  const [footerHeight, setFooterHeight] = useState(0);
  const drawer = width < 600;
  const compact = availableHeight < 420;
  const paginated = page !== undefined;
  const gutter = drawer ? 16 : 24;
  const verticalGap = compact ? 8 : 16;
  const bottom = verticalGap + (drawer && availableHeight >= height - 1 ? insets.bottom : 0);
  const childArray = Children.toArray(children);
  const label = accessibilityLabel || ariaLabel || title;
  const buttons = childArray.filter((child) => isValidElement(child) && child.type === ModalButtons);
  const body = childArray.filter((child) => !isValidElement(child) || child.type !== ModalButtons);
  const horizontalPadding = {
    paddingLeft: gutter + (drawer ? insets.left : 0),
    paddingRight: gutter + (drawer ? insets.right : 0),
  };
  const cardStyle = useAnimatedStyle(() =>
    drawer
      ? { transform: [{ translateY: (1 - progress.value) * cardHeight }], opacity: cardHeight === 0 ? 0 : 1 }
      : { opacity: progress.value }
  );
  const onClosed = useCallback(() => onClosedRef.current?.(), []);

  useEffect(() => {
    onClosedRef.current = closeOverride ?? context?.completeClose;
  }, [closeOverride, context?.completeClose]);

  useEffect(() => {
    if (!isShown || cardHeight === 0) {
      if (isClosing) onClosed();
      return;
    }
    progress.value = withTiming(isClosing ? 0 : 1, { duration: 300, easing: Easing.out(Easing.cubic) }, (finished) => {
      if (finished && isClosing) scheduleOnRN(onClosed);
    });
    return () => cancelAnimation(progress);
  }, [progress, isClosing, isShown, cardHeight, onClosed]);

  const handleClose = () => {
    if (isClosing) return;
    onRequestClose?.();
    if (closeOverride) setLocallyClosing(true);
    else context?.closeModal();
  };

  if (!closeOverride && !context) {
    throw new Error('Modal requires a ModalProvider or closeOverride.');
  }

  // Keep page controls in place. Short forms can scroll their actions with the fields.
  const pinned = paginated || availableHeight - footerHeight >= 160;
  // Oversized summaries (e.g. at large text sizes) must still leave space for the list.
  const maxHeaderHeight = Math.max(0, availableHeight - (pinned ? footerHeight : 0)) / 2;
  const footer = buttons.length > 0 && (
    <View
      onLayout={(event) => setFooterHeight(event.nativeEvent.layout.height)}
      style={{ ...horizontalPadding, paddingTop: verticalGap, paddingBottom: bottom }}
    >
      <ModalRegion.Provider value={drawer ? 'sheetActions' : 'actions'}>{buttons}</ModalRegion.Provider>
    </View>
  );
  const content = (
    <>
      <Header style={{ ...horizontalPadding, paddingVertical: compact ? 4 : 12 }}>
        {title != null && <ModalTitle numberOfLines={compact ? 2 : 3}>{title}</ModalTitle>}
        <Button
          isIcon
          variant="tertiary"
          accessibilityLabel={closeLabel}
          onPress={handleClose}
          disabled={isClosing}
          hitSlop={4}
          style={{ marginRight: -8 }}
        >
          <Icon.X size={20} aria-hidden />
        </Button>
      </Header>
      {pinnedHeader && (
        <ModalBody
          $scheme={scheme}
          bounces={false}
          style={{ flexShrink: 0, maxHeight: maxHeaderHeight }}
          contentContainerStyle={{ ...horizontalPadding, paddingTop: 4, paddingBottom: 4 }}
        >
          {pinnedHeader}
        </ModalBody>
      )}
      <ModalBody
        key={page}
        $scheme={scheme}
        style={paginated && { flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        bounces={false}
      >
        <View
          style={{ ...horizontalPadding, paddingTop: 4, paddingBottom: footer ? verticalGap / 2 : bottom, gap: 16 }}
        >
          <ModalRegion.Provider value="body">{body}</ModalRegion.Provider>
        </View>
        {!pinned && footer}
      </ModalBody>
      {pinned && footer}
    </>
  );

  return (
    <NativeModal
      {...overlayModalProps}
      onShow={() => setIsShown(true)}
      onRequestClose={handleClose}
      accessibilityLabel={label}
      aria-labelledby={labelledBy}
    >
      {/* Padding keeps the Android dialog above the keyboard even with edge-to-edge system bars. */}
      <Wrapper behavior={Platform.OS === 'web' ? undefined : 'padding'}>
        <ModalBackdrop progress={progress} onPress={disableClickOutside ? undefined : handleClose} />
        <View
          pointerEvents="box-none"
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: drawer ? 'flex-end' : 'center',
            paddingTop: insets.top + (compact ? 8 : 24),
            paddingBottom: drawer ? 0 : insets.bottom + (compact ? 8 : 24),
            paddingLeft: drawer ? 0 : insets.left + 16,
            paddingRight: drawer ? 0 : insets.right + 16,
          }}
          onLayout={(event) => setAvailableHeight(event.nativeEvent.layout.height)}
        >
          <Animated.View
            style={[
              {
                flexShrink: 1,
                maxHeight: '100%',
                height: paginated ? '100%' : undefined,
                width: '100%',
                maxWidth: drawer ? undefined : size === 'wide' ? 680 : 480,
              },
              cardStyle,
            ]}
          >
            <ModalCard
              {...props}
              $drawer={drawer}
              role={Platform.OS === 'web' ? undefined : 'dialog'}
              accessibilityLabel={label}
              aria-labelledby={labelledBy}
              onLayout={(event) => {
                setCardHeight(event.nativeEvent.layout.height);
                props.onLayout?.(event);
              }}
              accessibilityViewIsModal
              onAccessibilityEscape={handleClose}
              style={[paginated && { flex: 1 }, style]}
            >
              {content}
            </ModalCard>
          </Animated.View>
        </View>
      </Wrapper>
    </NativeModal>
  );
};

const ModalTitle = styled(Text.H3)`
  flex: 1;
  align-self: center;
`;

export const ModalError = styled(Text.FormMessage).attrs({ role: 'alert' })`
  color: ${theme.colors.text.error};
`;

export const ModalButtons = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
  justify-content: flex-end;
`;
