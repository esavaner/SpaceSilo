import { parseServerBaseUrl } from '@repo/shared/common';

export const normalizeServerUrl = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return trimmed;
  }

  const explicitScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed);
  if (explicitScheme) {
    const protocol = explicitScheme[1].toLowerCase();
    if (protocol !== 'http' && protocol !== 'https') {
      return trimmed;
    }
  } else {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
    if (scheme && !/^\d/.test(trimmed.slice(scheme[0].length))) {
      return trimmed;
    }
  }

  const candidate = explicitScheme ? trimmed : `http://${trimmed}`;

  return parseServerBaseUrl(candidate)?.href.replace(/\/+$/, '') ?? candidate;
};
