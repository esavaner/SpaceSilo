import { useLayoutEffect, useRef } from 'react';
import { Platform, TVFocusGuideView, View, type ViewInstance, type ViewProps } from 'react-native';

export function preferredTVFocus(preferred: boolean) {
  if (Platform.OS !== 'web') return { hasTVPreferredFocus: preferred };
  return preferred ? { dataSet: { tvPreferred: 'true' } } : {};
}

type Props = Pick<ViewProps, 'children' | 'style' | 'pointerEvents'> & { trap?: boolean };

function WebFocusGroup({ trap, ...props }: Props) {
  const ref = useRef<ViewInstance>(null);
  const entered = useRef(false);
  useLayoutEffect(() => {
    const group = ref.current as unknown as HTMLElement | null;
    // Disabling Previous or Next at a boundary can return browser focus to the body.
    if (!group || (entered.current && !(trap && document.activeElement === document.body))) return;
    entered.current = true;
    group.querySelector<HTMLElement>('[data-tv-preferred]:not([aria-disabled="true"])')?.focus();
  });
  return <View {...props} ref={ref} />;
}

export function TVFocusGroup({ trap, ...props }: Props) {
  if (Platform.OS === 'web') return <WebFocusGroup {...props} trap={trap} />;
  return (
    <TVFocusGuideView
      {...props}
      autoFocus
      trapFocusUp={trap}
      trapFocusDown={trap}
      trapFocusLeft={trap}
      trapFocusRight={trap}
    />
  );
}
