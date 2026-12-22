import { createContext } from 'react';

export type ToasterProps = {
  offset?: number;
  onPress?: () => void;
  pressLabel?: string;
};

export const ToastPressContext = createContext<Pick<ToasterProps, 'onPress' | 'pressLabel'>>({});
