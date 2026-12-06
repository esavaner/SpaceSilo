import { setMarkdownTaskChecked } from '@repo/shared/common';
import { describe, expect, it } from 'vitest';

describe('Markdown task updates', () => {
  it('updates nested and ordered task items by parser index', () => {
    const markdown = ['- [ ] first', '  - [x] nested', '1. [ ] numbered'].join('\n');

    expect(setMarkdownTaskChecked(markdown, 1, false)).toBe(
      ['- [ ] first', '  - [ ] nested', '1. [ ] numbered'].join('\n')
    );
    expect(setMarkdownTaskChecked(markdown, 2, true)).toBe(
      ['- [ ] first', '  - [x] nested', '1. [x] numbered'].join('\n')
    );
  });

  it('leaves Markdown unchanged when the task is not present', () => {
    const markdown = '- [ ] only task';

    expect(setMarkdownTaskChecked(markdown, 4, true)).toBe(markdown);
  });

  it('skips task-like text inside fenced code blocks', () => {
    const markdown = ['```md', '- [ ] example', '```', '> - [ ] real task'].join('\n');

    expect(setMarkdownTaskChecked(markdown, 0, true)).toBe(
      ['```md', '- [ ] example', '```', '> - [x] real task'].join('\n')
    );
  });
});
