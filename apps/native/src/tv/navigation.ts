import { webTV, webTVKey, type TVKey } from './input';
import { exitTizen, registerTizenKeys } from './tizen';

type Direction = Extract<TVKey, 'left' | 'right' | 'up' | 'down'>;

const controls = 'button, a[href], input, textarea, select, [role][tabindex="0"]';
const excluded = '[inert], [aria-hidden="true"], [aria-disabled="true"], :disabled';
const lastContentFocus = new WeakMap<Element, HTMLElement>();

export function activeTVRouteButton() {
  return document.querySelector<HTMLElement>('[role="navigation"] [aria-selected="true"]');
}

// Keep horizontal movement on one row. Vertically, prefer the next row in the same column,
// but allow a shorter final row or a full-width control to take focus.
function distance(from: DOMRect, to: DOMRect, direction: Direction) {
  const horizontal = direction === 'left' || direction === 'right';
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const forward = horizontal ? dx : dy;
  if ((direction === 'left' || direction === 'up' ? -forward : forward) <= 1) return Infinity;
  if (horizontal) {
    if (to.top >= from.bottom || to.bottom <= from.top) return Infinity;
    return Math.abs(dx) + Math.abs(dy);
  }
  if (Math.abs(dy) < Math.min(from.height, to.height) / 2) return Infinity;
  const gap = Math.max(0, from.left - to.right, to.left - from.right);
  return Math.abs(dy) + gap * 2 + Math.abs(dx) / 4;
}

// A field can include a label, helper text or a row of tabs with a single tab stop.
function focusRect(item: HTMLElement) {
  return (item.closest('[data-tv-field]') ?? item).getBoundingClientRect();
}

function moveFocus(scope: ParentNode, current: HTMLElement | null, direction: Direction) {
  const from = current && scope.contains(current) && current !== document.body ? focusRect(current) : null;
  const scroll = from && current?.closest('[data-tv-scroll]');
  // Scrolled rows can lie behind the fixed header. Finish the list before leaving it.
  if (scroll && scope !== scroll && moveFocus(scroll, current, direction)) return true;
  let best: HTMLElement | undefined;
  let score = Infinity;
  for (const item of scope.querySelectorAll<HTMLElement>(controls)) {
    if (item === current || item.tabIndex < 0 || item.closest(excluded)) continue;
    const list = scope === scroll ? null : item.closest('[data-tv-scroll]');
    if (list && from && (scroll || direction !== 'down')) continue;
    const rect = focusRect(item);
    if (!rect.width || !rect.height) continue;
    if (list && rect.bottom <= list.getBoundingClientRect().top) continue;
    const next = from ? distance(from, rect, direction) : 0;
    if (next >= score || getComputedStyle(item).visibility !== 'visible') continue;
    best = item;
    score = next;
    if (!from) break;
  }
  if (!best) return false;
  best.focus({ preventScroll: true });
  best.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return document.activeElement === best;
}

// The router keeps one content tree per page. Remember each independently, like
// the native TV focus guide, even if the user visits another page in between.
function enterContent() {
  const content = document.querySelector('[data-tv-content]');
  if (!content) return;
  const previous = lastContentFocus.get(content);
  if (previous && content.contains(previous) && !previous.closest(excluded)) {
    previous.focus({ preventScroll: true });
    if (document.activeElement === previous) return;
  }
  const list = content.querySelector('[data-tv-scroll]');
  if (!list || !moveFocus(list, null, 'right')) moveFocus(content, null, 'right');
}

// webOS hides the Magic Remote cursor when switching to the directional pad.
// Hand focus to the pointed control without activating it or scrolling the page.
function installWebOSInput(resume: () => void) {
  let pointed: HTMLElement | null = null;
  function rememberPointer(event: MouseEvent) {
    pointed = event.target instanceof Element ? event.target.closest<HTMLElement>(controls) : null;
  }
  function cursorChanged(event: Event) {
    if ((event as CustomEvent).detail?.visibility !== false) return;
    const item = pointed;
    pointed = null;
    if (!item?.isConnected || item.closest(excluded) || item.tabIndex < 0) return;
    const overlay = document.querySelector('[popover], [aria-modal="true"]');
    if (!overlay || overlay.contains(item)) item.focus({ preventScroll: true });
  }
  document.addEventListener('mousemove', rememberPointer);
  document.addEventListener('mousedown', rememberPointer);
  document.addEventListener('cursorStateChange', cursorChanged);
  document.addEventListener('webOSRelaunch', resume);
  return () => {
    document.removeEventListener('mousemove', rememberPointer);
    document.removeEventListener('mousedown', rememberPointer);
    document.removeEventListener('cursorStateChange', cursorChanged);
    document.removeEventListener('webOSRelaunch', resume);
  };
}

export function installTVNavigation(onBack: (exit?: () => void) => boolean) {
  const exit =
    webTV === 'tizen' ? exitTizen : process.env.EXPO_PUBLIC_TV_WIDGET === 'webos' ? () => window.close() : undefined;
  let suspendedFocus: HTMLElement | null = null;
  function suspend() {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body)
      suspendedFocus = document.activeElement;
  }
  function resume() {
    if (document.activeElement === document.body && suspendedFocus?.isConnected && !suspendedFocus.closest(excluded))
      suspendedFocus.focus({ preventScroll: true });
    suspendedFocus = null;
  }
  function visibilityChanged() {
    if (document.hidden) suspend();
    else resume();
  }
  function navigate(event: KeyboardEvent) {
    const key = webTVKey(event);
    if (!key) return;
    const overlay = document.querySelector('[popover]') ?? document.querySelector('[aria-modal="true"]');
    if (key === 'back') {
      if (overlay) {
        // The shared popover and React Native Web modal both dismiss on Escape keyup.
        if (event.key === 'Escape') return;
        if (!event.repeat) document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }));
        event.preventDefault();
      } else if (event.repeat || onBack(exit)) event.preventDefault();
      else if (webTV === 'vidaa-app') {
        window.close();
        event.preventDefault();
      }
      return;
    }
    if (key !== 'left' && key !== 'right' && key !== 'up' && key !== 'down') return;
    const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (current?.isContentEditable || current instanceof HTMLTextAreaElement) return;
    if (
      current instanceof HTMLInputElement &&
      current.value &&
      (key === 'right' || (key === 'left' && current.selectionEnd !== 0))
    )
      return;
    const rail = overlay ? null : current?.closest('[role="navigation"]');
    if (rail) {
      event.preventDefault();
      if (key === 'up' || key === 'down') moveFocus(rail, current, key);
      if (key === 'right') enterContent();
      return;
    }
    const content = overlay ? null : current?.closest('[data-tv-content]');
    if (moveFocus(overlay ?? content ?? document, current, key)) {
      event.preventDefault();
    } else if (content && current && key === 'left') {
      const active = activeTVRouteButton();
      if (active) {
        lastContentFocus.set(content, current);
        active.focus({ preventScroll: true });
        event.preventDefault();
      }
    }
  }

  // TextInput stops bubbling. Also let Down leave a closed menu trigger without opening it.
  function capture(event: KeyboardEvent) {
    if (!(event.target instanceof HTMLElement)) return;
    const key = webTVKey(event);
    if ((webTV === 'tizen' || webTV === 'webos') && key === 'back' && event.target.matches('input, textarea')) {
      navigate(event);
      return;
    }
    // Let the shared tablist handle code-only remotes just like keyboard arrows.
    if ((key === 'up' || key === 'down') && !event.key.startsWith('Arrow') && event.target.matches('[role="tab"]')) {
      event.preventDefault();
      event.stopPropagation();
      event.target.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: key === 'up' ? 'ArrowUp' : 'ArrowDown',
          bubbles: true,
          cancelable: true,
        })
      );
      return;
    }
    // Code-only OK events need a click when the viewer hasn't handled the key.
    if (
      key === 'select' &&
      event.key !== 'Enter' &&
      event.target.matches(controls) &&
      !event.target.matches('input, textarea, select')
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) event.target.click();
      return;
    }
    if (key !== 'left' && key !== 'right' && key !== 'up' && key !== 'down') return;
    if (!event.target.matches('input, [aria-haspopup][aria-expanded="false"]')) return;
    navigate(event);
    if (event.defaultPrevented) event.stopPropagation();
  }

  // PageHeader handles search and album Back on document capture. Run next,
  // before React Native Web inputs stop propagation at the React root.
  document.body.addEventListener('keydown', capture, true);
  document.addEventListener('keydown', navigate);
  const releaseInput =
    webTV === 'tizen' ? registerTizenKeys() : webTV === 'webos' ? installWebOSInput(resume) : undefined;
  window.addEventListener('pagehide', suspend);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', visibilityChanged);
  return () => {
    releaseInput?.();
    document.body.removeEventListener('keydown', capture, true);
    document.removeEventListener('keydown', navigate);
    window.removeEventListener('pagehide', suspend);
    window.removeEventListener('pageshow', resume);
    document.removeEventListener('visibilitychange', visibilityChanged);
  };
}
