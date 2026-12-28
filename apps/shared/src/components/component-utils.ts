import {
  createContext,
  useCallback,
  useEffect,
  useId,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Platform, type PressableProps, type KeyDownEvent, type ViewInstance } from 'react-native';

export const ModalRegion = createContext<'body' | 'sheetActions' | 'actions' | null>(null);

// React Native Web filters title out of Pressable's DOM props.
export function useWebTitle(title?: string) {
  const attach = useCallback(
    (view: ViewInstance | null) => {
      if (!view) return;
      const element = view as unknown as HTMLElement;
      if (title) element.title = title;
      else element.removeAttribute('title');
    },
    [title]
  );
  return Platform.OS === 'web' ? attach : undefined;
}

export const useControlId = (prefix: string, id?: string) => {
  const generated = useId();
  return id || `${prefix}-${generated.replace(/:/g, '')}`;
};

// Web Pressable assigns tabIndex=0 even when focusable is false. TV uses focusable for D-pad navigation.
export const pressableFocus = (
  enabled: boolean,
  { focusable, tabIndex }: Pick<PressableProps, 'focusable' | 'tabIndex'>
) => {
  const canFocus = enabled && focusable !== false;
  return { focusable: canFocus, tabIndex: canFocus ? tabIndex : (-1 as const) };
};

// React Native Web already handles Space on buttons and Enter on all pressables.
export const webSpaceActivation =
  Platform.OS === 'web'
    ? {
        onKeyDown: (event: ReactKeyboardEvent<HTMLElement> | KeyDownEvent) => {
          if (!('key' in event)) return;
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

export const menuOptionSelector =
  ':is([role="option"], [role="menuitem"], [role="menuitemradio"]):not([aria-disabled="true"])';

export const webGroupNavigation = (role: 'tab' | 'menu') => {
  if (Platform.OS !== 'web') return {};
  const selector = role === 'menu' ? menuOptionSelector : `[role="${role}"]:not([aria-disabled="true"])`;
  return {
    onKeyDownCapture(event: ReactKeyboardEvent<HTMLElement> | KeyDownEvent) {
      if (!('key' in event)) return;
      const { key, currentTarget, target } = event;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const forward = key === (role === 'menu' ? 'ArrowDown' : 'ArrowRight');
      const backward = key === (role === 'menu' ? 'ArrowUp' : 'ArrowLeft');
      if (!forward && !backward && key !== 'Home' && key !== 'End') return;

      const items = Array.from(currentTarget.querySelectorAll<HTMLElement>(selector));
      if (!items.length) return;
      const index = items.findIndex((item) => item === target);
      if (index < 0 && !(role === 'menu' && target instanceof HTMLInputElement && (forward || backward))) return;

      let next: HTMLElement | undefined;
      if (key === 'Home') next = items[0];
      else if (key === 'End') next = items.at(-1);
      else if (forward) next = items[(index + 1) % items.length];
      else next = items.at(index <= 0 ? -1 : index - 1);
      if (!next) return;
      event.preventDefault();
      next.focus();
      if (role !== 'menu' && next !== target) next.click();
    },
  };
};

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

export const useNativeInteraction = ({ onFocus, onBlur, onPressIn, onPressOut }: Handlers = {}) => {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);

  if (Platform.OS === 'web') {
    return { isActive: false, onFocus, onBlur, onPressIn, onPressOut };
  }

  const handlers = {
    onFocus: (event) => {
      setFocused(true);
      onFocus?.(event);
    },
    onBlur: (event) => {
      setFocused(false);
      onBlur?.(event);
    },
    onPressIn: (event) => {
      setPressed(true);
      onPressIn?.(event);
    },
    onPressOut: (event) => {
      setPressed(false);
      onPressOut?.(event);
    },
  } satisfies Handlers;

  return { isActive: focused || pressed, ...handlers };
};

export const usePressableInteraction = (
  enabled: boolean,
  props: Handlers & Pick<PressableProps, 'focusable' | 'tabIndex'>
) => {
  const { isActive, ...handlers } = useNativeInteraction(props);
  return { $active: isActive, ...pressableFocus(enabled, props), ...handlers };
};
