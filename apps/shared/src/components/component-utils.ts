import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Platform, type PressableProps, type ViewStyle } from 'react-native';
import { useEffect, useState } from 'react';

// Animate opacity on this same layer; an opacity ancestor isolates the blur.
export const modalBackdropStyle: ViewStyle & { backdropFilter?: string } = {
  backgroundColor: 'rgba(0, 0, 0, 0.4)',
  ...(Platform.OS === 'web' ? { backdropFilter: 'blur(10px)' } : {}),
};

// React Native Web handles Enter and Space for buttons; synthesize Space for other interactive roles.
export const webSpaceActivation =
  Platform.OS === 'web'
    ? {
        onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
          const role = event.currentTarget.getAttribute('role');
          const isButton = role === 'button' || event.currentTarget.tagName.toLowerCase() === 'button';
          const isSpace = event.key === ' ' || event.key === 'Spacebar';
          if (event.target === event.currentTarget && isSpace && !isButton) {
            event.preventDefault();
            if (!event.repeat && event.currentTarget.getAttribute('aria-disabled') !== 'true') {
              event.currentTarget.click();
            }
          }
        },
      }
    : {};

let locks = 0;
let previousOverflow = '';

export const useWebScrollLock = (enabled = true) => {
  useEffect(() => {
    if (!enabled || Platform.OS !== 'web') return;
    if (locks++ === 0) {
      previousOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    return () => {
      if (--locks === 0) document.body.style.overflow = previousOverflow;
    };
  }, [enabled]);
};

type Handlers = Pick<PressableProps, 'onFocus' | 'onBlur' | 'onPressIn' | 'onPressOut'>;

export const useNativeInteraction = <T extends Handlers>(callbacks: T) => {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);

  if (Platform.OS === 'web') {
    return { isActive: false, ...callbacks };
  }

  const handlers = {
    onFocus: (event) => {
      setFocused(true);
      callbacks.onFocus?.(event);
    },
    onBlur: (event) => {
      setFocused(false);
      callbacks.onBlur?.(event);
    },
    onPressIn: (event) => {
      setPressed(true);
      callbacks.onPressIn?.(event);
    },
    onPressOut: (event) => {
      setPressed(false);
      callbacks.onPressOut?.(event);
    },
  } satisfies Handlers;

  return { isActive: focused || pressed, ...handlers };
};
