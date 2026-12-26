import {
  API_PREFIX_PATH,
  HOME_META_NAME,
  type InstanceSetupState,
  type AuthResponse,
  type SetupRequest,
} from '@repo/shared/common';
import { createApiError } from '../api/_client';
import { useEffect, useState } from 'react';

export const SETUP_COMPLETE_KEY = 'stowfinch-setup-complete';
type BundledHome = { state: InstanceSetupState; baseUrl: string };

function readBundledHome(): BundledHome | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  const state = document.querySelector<HTMLMetaElement>(`meta[name="${HOME_META_NAME}"]`)?.content;
  return state === 'unconfigured' || state === 'configured' ? { state, baseUrl: window.location.origin } : null;
}

export function useBundledHome() {
  const [home, setHome] = useState<BundledHome | null>();
  useEffect(() => setHome(readBundledHome()), []);
  return home;
}

export function isSameOrigin(first: string, second: string) {
  try {
    return new URL(first).origin === new URL(second).origin;
  } catch {
    return false;
  }
}

export async function requestHomeSetup(baseUrl: string, { email, password, name, serverName }: SetupRequest) {
  const response = await fetch(`${baseUrl}${API_PREFIX_PATH}/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name, serverName: serverName.trim() }),
  });
  if (!response.ok) throw await createApiError(response);
  return (await response.json()) as AuthResponse;
}
