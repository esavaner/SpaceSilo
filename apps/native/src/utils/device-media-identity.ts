import { createId } from '@/utils/common';
import { storage } from '@/utils/storage';

const INSTALLATION_ID_KEY = 'device-media-installation-id';

export const getDeviceMediaInstallationId = async () => {
  const stored = await storage.get(INSTALLATION_ID_KEY);
  if (stored) return stored;
  const created = createId();
  await storage.set(INSTALLATION_ID_KEY, created);
  return created;
};
