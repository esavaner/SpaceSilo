import { createContext, createElement, useContext, type Context, type PropsWithChildren } from 'react';

export function useRequiredContext<T>(context: Context<T | null>, provider: string) {
  const value = useContext(context);
  if (value === null) throw new Error(`${provider} missing`);
  return value;
}

export function createProvider<T>(name: string, useValue: () => T) {
  const context = createContext<T | null>(null);
  function Provider({ children }: PropsWithChildren) {
    return createElement(context, { value: useValue() }, children);
  }
  Provider.displayName = name;
  const useValueContext = () => useRequiredContext(context, name);
  return [Provider, useValueContext] as const;
}
