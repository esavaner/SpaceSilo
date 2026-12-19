import { useContext, type Context } from 'react';

export function useRequiredContext<T>(context: Context<T | null>, provider: string) {
  const value = useContext(context);
  if (value === null) throw new Error(`${provider} missing`);
  return value;
}
