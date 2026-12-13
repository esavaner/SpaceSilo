import { createId } from './common';
import { storage } from './storage';

const INSTALLATION_ID_KEY = 'device-media-installation-id';

const loadInstallationId = async () => {
  const stored = await storage.get(INSTALLATION_ID_KEY);
  if (stored) return stored;
  const created = createId();
  await storage.set(INSTALLATION_ID_KEY, created);
  return created;
};

let installationId: Promise<string> | undefined;

export const getDeviceMediaInstallationId = () =>
  (installationId ??= loadInstallationId().catch((error) => {
    installationId = undefined;
    throw error;
  }));
