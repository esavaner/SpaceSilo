export const setMarkdownTaskChecked = (markdown: string, taskIndex: number, checked: boolean) => {
  let currentIndex = 0;
  let activeFence: { character: string; length: number } | null = null;

  return markdown
    .split('\n')
    .map((line) => {
      const carriageReturn = line.endsWith('\r') ? '\r' : '';
      const content = carriageReturn ? line.slice(0, -1) : line;
      const fence = content.match(/^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})/)?.[1];

      if (activeFence) {
        if (fence?.[0] === activeFence.character && fence.length >= activeFence.length) {
          activeFence = null;
        }
        return line;
      }

      if (fence) {
        activeFence = { character: fence.charAt(0), length: fence.length };
        return line;
      }

      const updated = content.replace(
        /^((?:(?:[ \t]*>[ \t]?)*[ \t]*)(?:[-+*]|\d+[.)])[ \t]+\[)([ xX])(\][ \t]+)/,
        (match, prefix: string, _state: string, suffix: string) => {
          if (currentIndex++ !== taskIndex) return match;
          return `${prefix}${checked ? 'x' : ' '}${suffix}`;
        }
      );

      return `${updated}${carriageReturn}`;
    })
    .join('\n');
};
