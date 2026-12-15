import { type AuthResponse } from '@repo/shared/common';
import { API_PREFIX_PATH } from '@repo/shared/common';
import { createApiError } from '../api/_client';
import { useEffect, useState } from 'react';

export const SETUP_COMPLETE_KEY = 'spacesilo-setup-complete';
export const HOME_SETUP_STATES = ['unconfigured', 'configured'] as const;
export type HomeSetupState = (typeof HOME_SETUP_STATES)[number];

export type BundledHome = {
  state: HomeSetupState;
  baseUrl: string;
};

export function readHomeSetupState(root: ParentNode | undefined = typeof document === 'undefined' ? undefined : document) {
  const state = root?.querySelector<HTMLMetaElement>('meta[name="spacesilo-home"]')?.content;
  return HOME_SETUP_STATES.includes(state as HomeSetupState) ? (state as HomeSetupState) : undefined;
}

export function readBundledHome(): BundledHome | undefined {
  const state = readHomeSetupState();
  if (!state || typeof window === 'undefined') return undefined;
  return { state, baseUrl: window.location.origin };
}

export function useBundledHome() {
  const [home, setHome] = useState<BundledHome | null>();
  useEffect(() => setHome(readBundledHome() ?? null), []);
  return home;
}

export function isSameOrigin(first: string, second: string) {
  try {
    return new URL(first).origin === new URL(second).origin;
  } catch {
    return false;
  }
}

export async function requestHomeSetup(
  baseUrl: string,
  { email, password, name, serverName }: { email: string; password: string; name?: string; serverName: string }
) {
  const response = await fetch(`${baseUrl}${API_PREFIX_PATH}/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name, serverName: serverName.trim() }),
  });
  if (!response.ok) throw await createApiError(response);
  return (await response.json()) as AuthResponse;
}
