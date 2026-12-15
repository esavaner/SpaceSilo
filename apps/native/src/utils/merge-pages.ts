export type PageSource<T> = {
  serverId: string;
  pages: (T[] | undefined)[];
  isError: boolean;
};

/** Each page requests one extra row to distinguish an exact final page. */
export function mergePages<T extends { serverId: string }>(
  sources: PageSource<T>[],
  pageSize: number,
  compare: (a: T, b: T) => number,
  key: (item: T) => string
) {
  const loaded = new Map<string, T>();
  let boundary: T | undefined;
  let nextPage: number | undefined;

  for (const source of sources) {
    for (const [index, page] of source.pages.entries()) {
      if (!page) break;
      for (const item of page.slice(0, pageSize)) loaded.set(key(item), item);
      if (page.length <= pageSize) break;
      if (source.isError || source.pages[index + 1]) continue;

      // Only publish rows that cannot be preceded by an unseen row. A failed
      // server keeps its loaded rows but never holds back the healthy servers.
      const last = page[pageSize - 1];
      if (!boundary || compare(last, boundary) < 0) {
        boundary = last;
        nextPage = index + 1 === source.pages.length ? index + 1 : undefined;
      }
    }
  }

  return {
    items: [...loaded.values()].filter((item) => !boundary || compare(item, boundary) <= 0).sort(compare),
    next: boundary && nextPage ? { serverId: boundary.serverId, page: nextPage } : undefined,
  };
}
