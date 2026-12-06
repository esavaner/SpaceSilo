export const normalizeServerUrl = (value?: string): string | undefined => {
  const trimmed = value?.trim();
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

  try {
    const parsed = new URL(candidate);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname.length === 0) {
      return trimmed;
    }

    parsed.pathname = parsed.pathname.replace(/\/+$/, '');

    const serialized = parsed.toString();
    const suffixIndex = serialized.search(/[?#]/);
    if (suffixIndex === -1) {
      return serialized.replace(/\/+$/, '');
    }

    const prefix = serialized.slice(0, suffixIndex).replace(/\/+$/, '');
    return `${prefix}${serialized.slice(suffixIndex)}`;
  } catch {
    return candidate;
  }
};
