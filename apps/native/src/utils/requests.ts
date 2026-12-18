export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue | QueryValue[]>;

export const buildQuery = (path: string, query: QueryParams) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item != null) params.append(key, String(item));
    }
  }
  const suffix = params.toString();
  return suffix ? path + (path.includes('?') ? '&' : '?') + suffix : path;
};
