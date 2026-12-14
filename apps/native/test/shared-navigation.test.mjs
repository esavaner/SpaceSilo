import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { pressableFocus, webGroupNavigation, webSpaceActivation } from '../../shared/src/components/component-utils';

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
    expect(webGroupNavigation('tab')).toEqual({});
    expect(webGroupNavigation('radio')).toEqual({});
    expect(webGroupNavigation('menu')).toEqual({});
  });
});
