import { webTVKey, type TVKey } from './input';

type Direction = Extract<TVKey, 'left' | 'right' | 'up' | 'down'>;

const controls = 'button, a[href], input, textarea, select, [role][tabindex="0"]';
const excluded = '[inert], [aria-hidden="true"], [aria-disabled="true"], :disabled';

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

function moveFocus(scope: ParentNode, current: HTMLElement | null, direction: Direction) {
  const from = current && scope.contains(current) && current !== document.body ? current.getBoundingClientRect() : null;
  const scroll = from && current?.closest('[data-tv-scroll]');
  // Scrolled rows can lie behind the fixed header. Finish the list before leaving it.
  if (scroll && scope !== scroll && moveFocus(scroll, current, direction)) return true;
  let best: HTMLElement | undefined;
  let score = Infinity;
  for (const item of scope.querySelectorAll<HTMLElement>(controls)) {
    if (item === current || item.tabIndex < 0 || item.closest(excluded)) continue;
    const list = scope === scroll ? null : item.closest('[data-tv-scroll]');
    if (list && from && (scroll || direction !== 'down')) continue;
    const rect = item.getBoundingClientRect();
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

export function installTVNavigation(backToGallery: () => boolean) {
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
      } else if (!event.repeat && backToGallery()) event.preventDefault();
      return;
    }
    if (key !== 'left' && key !== 'right' && key !== 'up' && key !== 'down') return;
    const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (current?.isContentEditable || current instanceof HTMLTextAreaElement) return;
    if (current instanceof HTMLInputElement && (key === 'left' || key === 'right') && current.value) return;
    if (moveFocus(overlay ?? document, current, key)) event.preventDefault();
  }

  // TextInput stops bubbling. Also let Down leave a closed menu trigger without opening it.
  function capture(event: KeyboardEvent) {
    if (event.defaultPrevented || !event.key.startsWith('Arrow')) return;
    if (!(event.target instanceof HTMLElement && event.target.matches('input, [aria-haspopup][aria-expanded="false"]')))
      return;
    navigate(event);
    if (event.defaultPrevented) event.stopPropagation();
  }

  document.addEventListener('keydown', capture, true);
  document.addEventListener('keydown', navigate);
  return () => {
    document.removeEventListener('keydown', capture, true);
    document.removeEventListener('keydown', navigate);
  };
}
