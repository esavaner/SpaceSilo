import { useCallback, useEffect, useEffectEvent } from 'react';
import { Platform, useTVEventHandler } from 'react-native';
import { nativeTVKey, webTVKey, type TVKey } from './input';

type Props = { onKey: (key: TVKey) => boolean; modal: boolean };

function NativeRemote({ onKey }: Props) {
  const handleKey = useCallback<Parameters<typeof useTVEventHandler>[0]>(
    (event) => {
      const key = nativeTVKey(event, Platform.OS);
      if (key) onKey(key);
    },
    [onKey]
  );
  useTVEventHandler(handleKey);
  return null;
}

function WebRemote({ onKey, modal }: Props) {
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    // React Native Web already sends Escape to the active modal on keyup.
    if (modal && event.key === 'Escape') return;
    const key = webTVKey(event);
    if (!key) return;
    if (event.repeat && (key === 'select' || key === 'back' || key === 'playPause')) {
      event.preventDefault();
      return;
    }
    if (onKey(key)) event.preventDefault();
  });
  const suspend = useEffectEvent(() => onKey('pause'));
  useEffect(() => {
    const visibilityChanged = () => {
      if (document.hidden) suspend();
    };
    // Let the viewer claim paging and playback before general directional navigation.
    window.addEventListener('keydown', handleKey, true);
    window.addEventListener('pagehide', suspend);
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      window.removeEventListener('keydown', handleKey, true);
      window.removeEventListener('pagehide', suspend);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, []);
  return null;
}

export const TVRemote = Platform.OS === 'web' ? WebRemote : NativeRemote;
