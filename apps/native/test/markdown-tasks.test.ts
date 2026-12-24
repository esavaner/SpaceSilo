import { setMarkdownTaskChecked } from '../src/utils/markdown';
import { describe, expect, it } from 'vitest';

describe('Markdown task updates', () => {
  it('updates nested and ordered task items by parser index', () => {
    const markdown = '- [ ] first\n  - [x] nested\n1. [ ] numbered';
    expect(setMarkdownTaskChecked(markdown, 1, false)).toBe('- [ ] first\n  - [ ] nested\n1. [ ] numbered');
    expect(setMarkdownTaskChecked(markdown, 2, true)).toBe('- [ ] first\n  - [x] nested\n1. [x] numbered');
    expect(setMarkdownTaskChecked(markdown, 4, true)).toBe(markdown);
  });

  it('skips task-like text inside fenced code blocks', () => {
    const code = '````md\r\n```\r\n- [ ] example\r\n````\r\n';
    expect(setMarkdownTaskChecked(code + '> - [ ] real task\r\n', 0, true)).toBe(code + '> - [x] real task\r\n');
  });
});
