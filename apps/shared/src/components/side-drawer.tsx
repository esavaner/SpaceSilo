import { useEffect, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import styled from 'styled-components/native';
import { theme, useThemeColors } from '../config/theme';
import { FullScreenModal } from './full-screen-modal';
import { ModalBackdrop } from './modal-backdrop';

const Frame = styled.View`
  flex: 1;
  flex-direction: row;
`;

const Content = styled.View`
  flex: 1;
  min-width: 0;
`;

// Unlike hidden, clip prevents browser autofocus from scrolling the off-screen panel into view.
const Overlay = styled.View`
  flex: 1;
  overflow: ${Platform.OS === 'web' ? 'clip' : 'hidden'};
`;

const Panel = styled.View`
  flex: 1;
  background-color: ${theme.colors.surface.default};
  border-left: 1px solid ${theme.colors.surface.darker};
  border-right: 1px solid ${theme.colors.surface.darker};
`;

type Side = 'left' | 'right';

type DrawerPanelProps = {
  /** Set the initial value and wire any triggers in the caller. */
  open: boolean;
  side: Side;
  width: number;
  panel: ReactNode;
};

export type SideDrawerProps = Pick<DrawerPanelProps, 'open' | 'panel'> &
  Partial<Pick<DrawerPanelProps, 'side' | 'width'>> & { children?: ReactNode; accessibilityLabel?: string } & (
    | { mode?: 'push'; onClose?: () => void }
    | { mode: 'overlay'; onClose: () => void }
    | { mode: 'rail'; collapsedWidth: number }
  );

const useDrawerProgress = (open: boolean, ready: boolean, initial: number, setPresent: (present: boolean) => void) => {
  const progress = useSharedValue(initial);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const hide = () => {
      if (active) setPresent(false);
    };
    const timing = open
      ? { duration: 260, easing: Easing.out(Easing.cubic) }
      : { duration: 190, easing: Easing.inOut(Easing.quad) };
    progress.value = withTiming(open ? 1 : 0, timing, (finished) => {
      if (finished && !open) scheduleOnRN(hide);
    });
    return () => {
      active = false;
      cancelAnimation(progress);
    };
  }, [open, progress, ready, setPresent]);
  return progress;
};

const PushPanel = ({ open, side, width, panel }: DrawerPanelProps) => {
  const [present, setPresent] = useState(open);
  useEffect(() => {
    if (open) setPresent(true);
  }, [open]);
  const progress = useDrawerProgress(open, open || present, open ? 1 : 0, setPresent);
  const size = useAnimatedStyle(() => ({ width: width * progress.value }));

  return open || present ? (
    <Animated.View
      style={[styles.pushClip, size]}
      pointerEvents={open ? 'auto' : 'none'}
      aria-hidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
    >
      <View style={[styles.panel, { width, [side === 'left' ? 'right' : 'left']: 0 }]}>
        <Panel>{panel}</Panel>
      </View>
    </Animated.View>
  ) : null;
};

// Reserve only the icon strip. Expanding the same panel over the page keeps the
// focused control mounted and avoids reflowing lists under the drawer.
function RailPanel({
  open,
  side,
  width,
  panel,
  collapsedWidth,
  frameWidth,
}: DrawerPanelProps & {
  collapsedWidth: number;
  frameWidth: number;
}) {
  const reducedMotion = useReducedMotion();
  const colors = useThemeColors();
  return (
    <View style={{ width: collapsedWidth, zIndex: theme.zIndex.raised }}>
      {open && (
        <View
          pointerEvents="none"
          style={[styles.panel, { [side]: 0, width: frameWidth, backgroundColor: colors.overlay, opacity: 0.42 }]}
        />
      )}
      <Animated.View
        style={[
          styles.panel,
          {
            [side]: 0,
            width: open ? width : collapsedWidth,
            overflow: 'hidden',
            transitionProperty: 'width',
            transitionDuration: reducedMotion ? 0 : 180,
          },
        ]}
      >
        <Panel>{panel}</Panel>
      </Animated.View>
    </View>
  );
}

const OverlayPanel = ({
  open,
  side,
  width,
  panel,
  accessibilityLabel,
  onClose,
}: DrawerPanelProps & {
  accessibilityLabel?: string;
  onClose: () => void;
}) => {
  const { width: screenWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const panelWidth = Math.min(width, screenWidth);
  const [shown, setShown] = useState(false);
  const visible = open || shown;
  const progress = useDrawerProgress(open, shown, 0, setShown);
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: (side === 'left' ? -1 : 1) * panelWidth * (1 - progress.value) }],
  }));
  const dismiss = () => {
    if (open) onClose();
  };

  if (!visible) return null;
  return (
    <FullScreenModal accessibilityLabel={accessibilityLabel} onRequestClose={dismiss} onShow={() => setShown(true)}>
      <Overlay>
        <ModalBackdrop progress={progress} onPress={dismiss} />
        <Animated.View style={[styles.panel, { width: panelWidth, [side]: 0 }, slide]}>
          <Panel
            accessibilityViewIsModal
            role={Platform.OS === 'web' ? undefined : 'dialog'}
            accessibilityLabel={accessibilityLabel}
            onAccessibilityEscape={dismiss}
            style={{
              paddingTop: insets.top,
              paddingBottom: insets.bottom,
              paddingLeft: insets.left,
              paddingRight: insets.right,
            }}
          >
            {panel}
          </Panel>
        </Animated.View>
      </Overlay>
    </FullScreenModal>
  );
};

export const SideDrawer = (props: SideDrawerProps) => {
  const { open, side = 'left', width = 260, panel, children } = props;
  const [frameWidth, setFrameWidth] = useState<number>();
  const inline = props.mode !== 'overlay';
  const panelProps = { open, side, width: Math.min(width, frameWidth ?? width), panel };
  const drawer =
    props.mode === 'rail' ? (
      <RailPanel {...panelProps} collapsedWidth={props.collapsedWidth} frameWidth={frameWidth ?? width} />
    ) : inline ? (
      <PushPanel {...panelProps} />
    ) : null;
  return (
    <>
      {(inline || children != null) && (
        <Frame onLayout={(event) => setFrameWidth(event.nativeEvent.layout.width)}>
          {side === 'left' ? drawer : null}
          <Content>{children}</Content>
          {side === 'right' ? drawer : null}
        </Frame>
      )}
      {props.mode === 'overlay' && (
        <OverlayPanel
          accessibilityLabel={props.accessibilityLabel}
          open={open}
          side={side}
          width={width}
          panel={panel}
          onClose={props.onClose}
        />
      )}
    </>
  );
};

const styles = StyleSheet.create({
  panel: { position: 'absolute', top: 0, bottom: 0 },
  pushClip: { overflow: 'hidden' },
});
