import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { pressableFocus, webGroupNavigation, webSpaceActivation } from '../../../shared/src/components/component-utils';
import { webDrawerNavigation } from '@/utils/drawer-navigation';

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
  it('keeps closing drawers out of the tab order and leaves closed-drawer arrows alone', () => {
    expect(webDrawerNavigation('drawer', false, { current: null })).toEqual({ inert: true });
    expect(webDrawerNavigation('content', false, { current: null })).toEqual({});
  });

  it('leaves normal tabbing, text editing, local navigation, shortcuts and modal events alone', () => {
    vi.stubGlobal('HTMLElement', class {});
    const current = Object.assign(new HTMLElement(), { querySelector: item });
    const { onKeyDown } = webDrawerNavigation('content', true, { current });
    const event = {
      key: 'ArrowLeft',
      target: Object.assign(new HTMLElement(), { closest: () => null }),
      currentTarget: { contains: () => true },
      preventDefault: vi.fn(),
    };
    for (const override of [
      { key: 'Tab' },
      { key: 'ArrowRight' },
      { altKey: true },
      { shiftKey: true },
      { defaultPrevented: true },
      { target: Object.assign(new HTMLElement(), { isContentEditable: true }) },
      { currentTarget: { contains: () => false } },
    ]) {
      onKeyDown({ ...event, ...override });
    }
    for (const control of ['input', 'textarea', '[role="slider"]', '[role="tab"]', '[popover]']) {
      event.target.closest = (selector) => selector.includes(control);
      onKeyDown(event);
    }
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});

describe('shared control navigation', () => {
  it('moves from a search field into the menu without selecting or hijacking text editing', () => {
    vi.stubGlobal('HTMLInputElement', class {});
    const search = new HTMLInputElement();
    const choices = [item(), item()];
    const { onKeyDownCapture } = webGroupNavigation('menu');
    const preventDefault = vi.fn();
    const currentTarget = { querySelectorAll: vi.fn().mockReturnValue(choices) };
    const navigate = (key, target) => onKeyDownCapture({ key, target, currentTarget, preventDefault });
    currentTarget.querySelectorAll.mockReturnValueOnce([]);
    navigate('ArrowDown', search);
    navigate('Home', search);
    expect(preventDefault).not.toHaveBeenCalled();
    navigate('ArrowUp', search);
    navigate('ArrowDown', choices[1]);
    expect(currentTarget.querySelectorAll).toHaveBeenCalledWith(
      expect.stringContaining(':not([aria-disabled="true"])')
    );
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
    expect(webGroupNavigation('menu')).toEqual({});
  });
});
