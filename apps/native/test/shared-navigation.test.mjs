import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { pressableFocus, webGroupNavigation, webSpaceActivation } from '../../shared/src/components/component-utils';
import { webDrawerNavigation } from '../src/utils/drawer-navigation';

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return 'web';
    },
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const item = () => ({ focus: vi.fn(), click: vi.fn() });

describe('drawer keyboard navigation', () => {
  function setup() {
    vi.stubGlobal('HTMLElement', class {});
    const first = item();
    const selected = item();
    const pane = Object.assign(new HTMLElement(), {
      querySelector: (selector) => (selector === '[aria-selected="true"]' ? selected : first),
    });
    const event = {
      target: Object.assign(new HTMLElement(), { closest: () => null }),
      currentTarget: { contains: () => true },
      preventDefault: vi.fn(),
    };
    return { first, selected, destination: { current: pane }, event };
  }

  it('jumps to the active screen and back to the selected route without activating either', () => {
    const { first, selected, destination, event } = setup();
    webDrawerNavigation('drawer', true, destination).onKeyDown({ ...event, key: 'ArrowRight' });
    expect(first.focus).toHaveBeenCalledOnce();
    webDrawerNavigation('content', true, destination).onKeyDown({ ...event, key: 'ArrowLeft' });
    expect(selected.focus).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(first.click).not.toHaveBeenCalled();
    expect(selected.click).not.toHaveBeenCalled();
  });

  it('dismisses the overlay instead of focusing content behind its focus trap', () => {
    const { first, destination, event } = setup();
    const close = vi.fn();
    webDrawerNavigation('drawer', true, destination, close).onKeyDown({ ...event, key: 'ArrowRight' });
    expect(close).toHaveBeenCalledOnce();
    expect(first.focus).not.toHaveBeenCalled();
  });

  it('keeps closing drawers out of the tab order and leaves closed-drawer arrows alone', () => {
    expect(webDrawerNavigation('drawer', false, { current: null })).toEqual({ inert: true });
    expect(webDrawerNavigation('content', false, { current: null })).toEqual({});
  });

  it('leaves normal tabbing, text editing, local navigation, shortcuts and modal events alone', () => {
    const { destination, event } = setup();
    const { onKeyDown } = webDrawerNavigation('content', true, destination);
    for (const override of [
      { key: 'Tab' },
      { key: 'ArrowRight' },
      { altKey: true },
      { shiftKey: true },
      { defaultPrevented: true },
      { target: Object.assign(new HTMLElement(), { isContentEditable: true }) },
      { currentTarget: { contains: () => false } },
    ]) {
      onKeyDown({ ...event, key: 'ArrowLeft', ...override });
    }
    for (const control of ['input', 'textarea', '[role="slider"]', '[role="tab"]', '[popover]']) {
      event.target.closest = (selector) => selector.includes(control);
      onKeyDown({ ...event, key: 'ArrowLeft' });
    }
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});

function navigate(role, key, target, enabled) {
  const preventDefault = vi.fn();
  const currentTarget = {
    querySelectorAll(selector) {
      expect(selector).toContain(':not([aria-disabled="true"])');
      return enabled;
    },
  };
  webGroupNavigation(role).onKeyDownCapture({ key, target, currentTarget, preventDefault });
  return preventDefault;
}

describe('shared control navigation', () => {
  it.each(['tab', 'radio'])('wraps and activates the next enabled %s', (role) => {
    const first = item();
    const last = item();
    const enabled = [first, last];
    navigate(role, 'ArrowRight', last, enabled);
    navigate(role, 'ArrowLeft', first, enabled);
    navigate(role, 'Home', last, enabled);
    navigate(role, 'End', first, enabled);
    for (const control of enabled) {
      expect(control.focus).toHaveBeenCalledTimes(2);
      expect(control.click).toHaveBeenCalledTimes(2);
    }
  });

  it('leaves Tab and vertical scrolling alone on horizontal tabs', () => {
    const tab = item();
    for (const key of ['Tab', 'ArrowDown', 'ArrowUp']) {
      expect(navigate('tab', key, tab, [tab])).not.toHaveBeenCalled();
    }
    expect(tab.click).not.toHaveBeenCalled();
  });

  it('moves from a search field into the menu without selecting or hijacking text editing', () => {
    vi.stubGlobal('HTMLInputElement', class {});
    const search = new HTMLInputElement();
    const choices = [item(), item()];
    expect(navigate('menu', 'Home', search, choices)).not.toHaveBeenCalled();
    expect(navigate('menu', 'ArrowDown', search, [])).not.toHaveBeenCalled();
    navigate('menu', 'ArrowUp', search, choices);
    navigate('menu', 'ArrowDown', choices[1], choices);
    for (const choice of choices) {
      expect(choice.focus).toHaveBeenCalledOnce();
      expect(choice.click).not.toHaveBeenCalled();
    }
  });

  it('activates a tab once per Space press and leaves buttons to the platform', () => {
    const target = { ...item(), tagName: 'DIV', getAttribute: () => 'tab' };
    const event = { key: ' ', target, currentTarget: target, preventDefault: vi.fn() };
    webSpaceActivation.onKeyDown(event);
    webSpaceActivation.onKeyDown({ ...event, repeat: true });
    target.tagName = 'BUTTON';
    webSpaceActivation.onKeyDown(event);
    expect(target.click).toHaveBeenCalledOnce();
  });

  it('excludes disabled and non-interactive controls from both focus systems', () => {
    const skipped = { focusable: false, tabIndex: -1 };
    expect(pressableFocus(false, { tabIndex: 0, focusable: true })).toEqual(skipped);
    expect(pressableFocus(true, { focusable: false })).toEqual(skipped);
    expect(pressableFocus(true, { tabIndex: -1 })).toEqual({ focusable: true, tabIndex: -1 });
  });

  it('keeps directional navigation native on Android TV', () => {
    vi.spyOn(Platform, 'OS', 'get').mockReturnValue('android');
    expect(webDrawerNavigation('drawer', true, { current: null })).toEqual({});
    expect(webGroupNavigation('tab')).toEqual({});
    expect(webGroupNavigation('radio')).toEqual({});
    expect(webGroupNavigation('menu')).toEqual({});
  });
});
