import type { KeyboardEvent, RefObject } from 'react';
import { Platform, type ViewInstance, type KeyDownEvent } from 'react-native';

const arrowControls =
  'input, textarea, select, audio, video, [popover], [role="slider"], [role="tab"], [role="radio"], [role="menu"], [role="listbox"], [role="combobox"]';

export function webDrawerNavigation(
  from: 'drawer' | 'content',
  open: boolean,
  destination: RefObject<ViewInstance | null>,
  closeOverlay?: () => void
) {
  if (Platform.OS !== 'web') return {};
  if (!open) return from === 'drawer' ? { inert: true } : {};

  return {
    onKeyDown(event: KeyboardEvent<HTMLElement> | KeyDownEvent) {
      if (!('key' in event)) return;
      if (event.key !== (from === 'drawer' ? 'ArrowRight' : 'ArrowLeft')) return;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const { target, currentTarget } = event;
      // React events from portaled modals also bubble through the tab layout.
      if (!(target instanceof HTMLElement) || !currentTarget.contains(target)) return;
      if (target.isContentEditable || target.closest(arrowControls)) return;

      if (closeOverlay) {
        // The modal restores focus to its trigger after the exit animation.
        event.preventDefault();
        closeOverlay();
        return;
      }

      const pane = destination.current;
      if (!(pane instanceof HTMLElement)) return;
      const selected = from === 'content' ? pane.querySelector<HTMLElement>('[aria-selected="true"]') : null;
      const next = selected ?? pane.querySelector<HTMLElement>('[tabindex="0"]');
      if (!next) return;
      event.preventDefault();
      next.focus();
    },
  };
}
