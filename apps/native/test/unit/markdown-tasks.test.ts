import { setMarkdownTaskChecked } from '@/utils/markdown';
import { expect, it } from 'vitest';

it('preserves CRLF and fenced examples when updating a quoted task', () => {
  const code = '````md\r\n```\r\n- [ ] example\r\n````\r\n';
  const markdown = code + '> - [ ] real task\r\n';
  expect(setMarkdownTaskChecked(markdown, 0, true)).toBe(code + '> - [x] real task\r\n');
  expect(setMarkdownTaskChecked(markdown, 1, true)).toBe(markdown);
});
