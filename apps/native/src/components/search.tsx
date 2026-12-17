import type { ReactNode } from 'react';
import { ScrollView, useWindowDimensions } from 'react-native';
import { ServerErrors } from './ServerErrors';
import type { ServerQueryError } from '@/hooks/useServerQueries';

export function SearchResults({ options, errors }: { options: ReactNode[]; errors: ServerQueryError[] }) {
  const { height } = useWindowDimensions();
  if (!options.length && !errors.length) return null;
  return (
    <ScrollView style={{ maxHeight: Math.min(320, height * 0.4), flexGrow: 0 }} keyboardShouldPersistTaps="handled">
      <ServerErrors errors={errors} />
      {options}
    </ScrollView>
  );
}
