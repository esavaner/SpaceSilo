import { toast } from '@/lib/toast';
import { storage } from '@/utils/storage';
import { Switch } from '@repo/shared/native';
import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

const SHOW_ORIGINALS_KEY = 'viewer-show-originals';
let showOriginals = storage.getSync(SHOW_ORIGINALS_KEY) === 'true';
const getSnapshot = () => showOriginals;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useShowOriginals = () => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

export function ShowOriginalsSwitch({ previewOnly = false, reverse }: { previewOnly?: boolean; reverse?: boolean }) {
  const { t } = useTranslation();
  const checked = useShowOriginals();
  const [saving, setSaving] = useState(false);

  const save = async (value: boolean) => {
    setSaving(true);
    try {
      await storage.set(SHOW_ORIGINALS_KEY, String(value));
      showOriginals = value;
      for (const listener of listeners) listener();
    } catch (error) {
      console.error('Failed to save viewer preference', error);
      toast.error('settingsSaveFailed', t('settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Switch
      reverse={reverse}
      label={t('settings.showOriginals')}
      info={previewOnly ? t('viewer.convertedPreview') : undefined}
      checked={checked}
      disabled={saving}
      onValueChange={(value) => void save(value)}
    />
  );
}
