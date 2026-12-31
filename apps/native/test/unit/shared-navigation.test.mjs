import { createElement, useImperativeHandle } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { pressableFocus, webGroupNavigation, webSpaceActivation } from '../../../shared/src/components/component-utils';
import { preferredTVFocus, TVFocusGroup } from '../../../shared/src/components/tv-focus.tsx';
import { createTestRoot } from '../fixtures/react-root.mjs';
import { webDrawerNavigation } from '@/utils/drawer-navigation';
import { webTVKey, webTVMode } from '@/tv/input';

vi.mock('react-native', () => ({
  View({ ref, children }) {
    useImperativeHandle(
      ref,
      () => ({
        querySelector: (selector) =>
          children.find((item) => item.dataSet?.tvPreferred && selector.includes('[data-tv-preferred]')),
      }),
      [children]
    );
    return null;
  },
  Platform: {
    get OS() {
      return 'web';
    },
  },
}));

beforeEach(({ onTestFinished }) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

const item = () => ({ focus: vi.fn(), click: vi.fn() });

describe('web TV input', () => {
  it('recognizes TV browser markers without switching ordinary browsers or Tizen phones', () => {
    for (const agent of [
      'SMART-TV; Linux; Tizen 7.0',
      'Linux; HisenseTV; VIDAA/8.0',
      'Web0S; Linux/SmartTV',
      'webOS.TV',
    ]) {
      expect(webTVMode(`Mozilla/5.0 (${agent})`, '')).toBeDefined();
    }
    for (const agent of [
      'Windows NT 10.0',
      'Linux; Android 15; Pixel',
      'Linux; Tizen 3.0; Mobile',
      'iPhone; CPU iPhone OS',
    ]) {
      expect(webTVMode(`Mozilla/5.0 (${agent})`, '')).toBeUndefined();
    }
  });

  it('recognizes Samsung TVs and handles Return independently of Backspace and VIDAA', () => {
    expect(webTVMode('Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)', '')).toBe('tizen');
    expect(webTVMode('', '?tv=tizen')).toBe('tizen');
    for (const [keyCode, action] of [
      [10009, 'back'],
      [10252, 'playPause'],
      [10232, 'previous'],
      [10233, 'next'],
    ]) {
      expect(webTVKey({ keyCode }, 'tizen')).toBe(action);
      expect(webTVKey({ keyCode }, 'vidaa')).toBeUndefined();
      expect(webTVKey({ keyCode }, 'browser')).toBeUndefined();
    }
    expect(webTVKey({ keyCode: 8, key: 'Backspace' }, 'tizen')).toBeUndefined();
    expect(webTVKey({ keyCode: 463 }, 'tizen')).toBeUndefined();
    expect(webTVKey({ keyCode: 415 }, 'tizen')).toBe('play');
    expect(webTVKey({ keyCode: 37 }, 'tizen')).toBe('left');
  });

  it('maps webOS Back and transport keys without taking over ordinary web browsers', () => {
    expect(webTVMode('Mozilla/5.0 (Web0S; Linux/SmartTV)', '')).toBe('webos');
    expect(webTVMode('webOS.TV', '')).toBe('webos');
    expect(webTVMode('', '?tv=webos')).toBe('webos');
    expect(webTVKey({ keyCode: 461 }, 'webos')).toBe('back');
    expect(webTVKey({ keyCode: 461 }, 'browser')).toBeUndefined();
    expect(webTVKey({ keyCode: 10009 }, 'webos')).toBeUndefined();
    expect(webTVKey({ keyCode: 8 }, 'webos')).toBeUndefined();
    expect(webTVKey({ keyCode: 417 }, 'webos')).toBe('fastForward');
  });

  it('limits numeric remote keys and launcher exit to the intended VIDAA entry', () => {
    expect(webTVMode('VIDAA/8.0', '?tv=1')).toBe('vidaa');
    expect(webTVMode('', '?tv=vidaa')).toBe('vidaa');
    expect(webTVMode('', '?tv=vidaa-app')).toBe('vidaa-app');
    for (const [keyCode, action] of [
      [415, 'play'],
      [19, 'pause'],
      [463, 'playPause'],
      [413, 'stop'],
      [417, 'fastForward'],
      [412, 'rewind'],
      [8, 'back'],
    ]) {
      expect(webTVKey({ keyCode }, 'vidaa')).toBe(action);
      expect(webTVKey({ keyCode }, 'browser')).toBeUndefined();
    }
    expect(webTVKey({ key: 'Backspace', target: { isContentEditable: true } }, 'vidaa')).toBeUndefined();
    expect(webTVKey({ keyCode: 8, isComposing: true }, 'vidaa')).toBeUndefined();
  });

  it('leaves shortcuts, text selection, composition and consumed keys alone', () => {
    for (const flag of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'isComposing', 'defaultPrevented']) {
      expect(webTVKey({ key: 'ArrowDown', [flag]: true })).toBeUndefined();
    }
  });
});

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
  it.each([
    ['horizontal', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'],
    ['vertical', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'],
  ])('moves and selects %s tabs only along their own axis', (orientation, next, previous, exit, back) => {
    const choices = [item(), item(), item()];
    const currentTarget = { querySelectorAll: () => choices };
    const { onKeyDownCapture } = webGroupNavigation('tab', orientation);
    const preventDefault = vi.fn();
    const navigate = (key) => onKeyDownCapture({ key, target: choices[0], currentTarget, preventDefault });
    navigate(exit);
    navigate(back);
    expect(preventDefault).not.toHaveBeenCalled();
    navigate(next);
    navigate(previous);
    expect(preventDefault).toHaveBeenCalledTimes(2);
    for (const choice of choices.slice(1)) {
      expect(choice.focus).toHaveBeenCalledOnce();
      expect(choice.click).toHaveBeenCalledOnce();
    }
  });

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

  it('focuses a preferred web TV control on entry without stealing focus on re-render', () => {
    const root = createTestRoot();
    const previous = item();
    const play = { ...item(), ...preferredTVFocus(true) };
    const render = (key) => root.render(createElement(TVFocusGroup, { key }, [previous, play]));
    render('controls');
    render('controls');
    expect(previous.focus).not.toHaveBeenCalled();
    expect(play.focus).toHaveBeenCalledOnce();
    render('new-controls');
    expect(play.focus).toHaveBeenCalledTimes(2);
  });

  it('recovers focus when the viewer loses a control at the end of the gallery', () => {
    const root = createTestRoot();
    const body = {};
    vi.stubGlobal('document', { body, activeElement: body });
    const previous = { ...item(), ...preferredTVFocus(true) };
    const next = { ...item(), ...preferredTVFocus(true) };
    const render = (control) => root.render(createElement(TVFocusGroup, { trap: true }, [control]));
    render(previous);
    document.activeElement = previous;
    render(next);
    expect(next.focus).not.toHaveBeenCalled();
    document.activeElement = body;
    render(next);
    expect(next.focus).toHaveBeenCalledOnce();
  });

  it('keeps directional navigation native on Android TV', () => {
    vi.spyOn(Platform, 'OS', 'get').mockReturnValue('android');
    expect(preferredTVFocus(true)).toEqual({ hasTVPreferredFocus: true });
    expect(webDrawerNavigation('drawer', true, { current: null })).toEqual({});
    expect(webGroupNavigation('tab')).toEqual({});
    expect(webGroupNavigation('menu')).toEqual({});
  });
});
