import type React from 'react';
import { ServerErrors } from './ServerErrors';
import type { ServerQueryError } from '@/hooks/useServerQueries';
import { TextInput } from 'react-native';
import styled from 'styled-components/native';
import { Input, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';

const SearchContainer = styled.View<{ $open: boolean }>`
  position: relative;
  z-index: ${({ $open }) => ($open ? theme.zIndex.dropdown : theme.zIndex.base)};
`;

const Results = styled.ScrollView`
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  margin-top: ${theme.spacing[100]};
  min-width: 96px;
  max-height: 320px;
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.weak};
  border-width: ${theme.borderWeight[25]};
  border-color: ${theme.colors.neutral.base};
  box-shadow: 0 4px 12px ${theme.colors.shadow.base};
`;

type Props = React.ComponentProps<typeof TextInput> & {
  options: React.ReactNode[];
  errors: ServerQueryError[];
};

export const Search = ({ options, errors, ...rest }: Props) => {
  const { t } = useTranslation();
  const isDropdownOpen = options.length > 0 || errors.length > 0;

  return (
    <SearchContainer $open={isDropdownOpen}>
      <Input {...rest} hideLabel label={rest.placeholder || t('search')} />
      {isDropdownOpen && (
        <Results keyboardShouldPersistTaps="handled">
          <ServerErrors errors={errors} />
          {options}
        </Results>
      )}
    </SearchContainer>
  );
};
