import { Loader } from '@repo/shared/native';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

const StartupContext = createContext<(() => void) | undefined>(undefined);

export function StartupProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [starting, setStarting] = useState(true);
  const finish = useCallback(() => setStarting(false), []);

  return (
    <StartupContext.Provider value={starting ? finish : undefined}>
      {children}
      {starting && <Loader fullPage title={t('nav.app')} accessibilityLabel={t('loading')} />}
    </StartupContext.Provider>
  );
}

export function useStartupLoader(ready: boolean) {
  const finish = useContext(StartupContext);
  useEffect(() => {
    if (ready) finish?.();
  }, [finish, ready]);
  return !!finish;
}
