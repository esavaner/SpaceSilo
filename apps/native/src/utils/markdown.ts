// Match the task index reported by the Markdown renderer, skipping fenced examples.
export function setMarkdownTaskChecked(markdown: string, taskIndex: number, checked: boolean) {
  const lines = markdown.split('\n');
  let fence: string | undefined;
  for (const [index, line] of lines.entries()) {
    const marker = line.match(/^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence) continue;
    const task = line.match(/^[ \t]*(?:>[ \t]*)*(?:[-+*]|\d+[.)])[ \t]+\[(?=[ xX]\][ \t])/);
    if (!task || taskIndex-- !== 0) continue;
    lines[index] = task[0] + (checked ? 'x' : ' ') + line.slice(task[0].length + 1);
    return lines.join('\n');
  }
  return markdown;
}
