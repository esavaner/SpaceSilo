import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewProps } from 'react-native';
import styled from 'styled-components/native';
import { theme } from '../config/theme';
import { Button } from './button';
import { Input } from './input';
import { Icon } from '../assets/icons';
import { Text } from './text';

const Container = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
`;
const StaticPage = styled.View`
  padding: ${theme.spacing[100]} ${theme.spacing[200]};
  min-width: 40px;
  min-height: 40px;
  align-items: center;
  justify-content: center;
`;
const CurrentPage = styled(StaticPage)`
  background-color: ${theme.colors.primary.default};
  border-radius: ${theme.radius[150]};
`;
const PageJumpInput = ({
  totalPages,
  defaultPage,
  onJump,
  label,
}: {
  totalPages: number;
  defaultPage: number;
  label?: string;
  onJump: (page: number) => void;
}) => {
  const [value, setValue] = useState(String(defaultPage));
  const updatedRef = useRef(false);

  const jump = () => {
    if (updatedRef.current) {
      return;
    }
    const page = parseInt(value, 10);
    if (!isNaN(page) && page >= 1 && page <= totalPages) {
      updatedRef.current = true;
      onJump(page - 1);
    }
  };

  return (
    <Input
      hideLabel
      label={label ?? 'Jump to page'}
      inputMode="numeric"
      value={value}
      style={{ textAlign: 'center', width: 64 }}
      onBlur={jump}
      onChangeText={(text) => {
        updatedRef.current = false;
        setValue(text.replace(/\D/g, ''));
      }}
      onSubmitEditing={jump}
    />
  );
};

type Props = ViewProps & {
  perPage: number;
  currentPage: number;
  totalCount: number;
  paginate: (page: number) => void;
  variant?: 'default' | 'simple';
  jumper?: boolean;
  labels?: { previous: string; next: string; jump: string };
};

export const Pagination = ({
  perPage,
  totalCount,
  currentPage,
  paginate,
  variant = 'default',
  jumper,
  labels,
  ...rest
}: Props) => {
  if (totalCount <= perPage) {
    return null;
  }

  const totalPages = Math.ceil(totalCount / perPage);
  const prevDisabled = currentPage <= 0;
  const nextDisabled = currentPage >= totalPages - 1;
  const current = (
    <CurrentPage accessible aria-current="page" aria-live="polite">
      <Text.Button color={theme.colors.text.light}>{currentPage + 1}</Text.Button>
    </CurrentPage>
  );
  const jump = jumper && (
    <PageJumpInput
      label={labels?.jump}
      key={currentPage}
      totalPages={totalPages}
      defaultPage={currentPage + 1}
      onJump={paginate}
    />
  );

  if (variant === 'simple') {
    return (
      <Container {...rest}>
        <Button
          isIcon
          variant="tertiary"
          disabled={prevDisabled}
          accessibilityLabel={labels?.previous ?? 'Previous page'}
          onPress={() => paginate(currentPage - 1)}
        >
          <Icon.ArrowLeft aria-hidden />
        </Button>
        {jump || current}
        <Text.M>/</Text.M>
        <StaticPage>
          <Text.Button color={theme.colors.primary.inverted}>{totalPages}</Text.Button>
        </StaticPage>
        <Button
          isIcon
          variant="tertiary"
          disabled={nextDisabled}
          accessibilityLabel={labels?.next ?? 'Next page'}
          onPress={() => paginate(currentPage + 1)}
        >
          <Icon.ArrowRight aria-hidden />
        </Button>
      </Container>
    );
  }

  const pageButtons = (first: number, last: number) => {
    const pages =
      last - first >= 3 ? [first, null, last] : Array.from({ length: last - first + 1 }, (_, i) => first + i);
    return pages.map((page) =>
      page === null ? (
        <StaticPage key={`gap-${first}`} accessible={false} aria-hidden>
          <Text.Button color={theme.colors.primary.inverted}>...</Text.Button>
        </StaticPage>
      ) : (
        <Button isIcon key={page} onPress={() => paginate(page)} variant="tertiary">
          {page + 1}
        </Button>
      )
    );
  };

  return (
    <Container {...rest}>
      <Button variant="tertiary" disabled={prevDisabled} onPress={() => paginate(currentPage - 1)}>
        <Icon.ArrowLeft aria-hidden /> Previous
      </Button>
      {pageButtons(0, currentPage - 1)}
      {current}
      {pageButtons(currentPage + 1, totalPages - 1)}
      <Button variant="tertiary" disabled={nextDisabled} onPress={() => paginate(currentPage + 1)}>
        Next <Icon.ArrowRight aria-hidden />
      </Button>
      {jump && (
        <>
          <Text.M>Go to</Text.M>
          {jump}
          <Text.M>page</Text.M>
        </>
      )}
    </Container>
  );
};

export const usePagination = <T,>(data: readonly T[] = [], pageSize = 10) => {
  const [unsafeCurrent, setCurrent] = useState(0);
  const totalCount = data.length;
  const itemsPerPage = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : 10;
  const totalPages = Math.ceil(totalCount / itemsPerPage);
  const lastPage = Math.max(totalPages - 1, 0);
  const currentPage = Math.min(unsafeCurrent, lastPage);

  const paginate = useCallback(
    (page: number) => {
      if (Number.isFinite(page)) setCurrent(Math.min(Math.max(Math.trunc(page), 0), lastPage));
    },
    [lastPage]
  );

  const start = currentPage * itemsPerPage;
  const end = start + itemsPerPage;
  const currentItems = data.slice(start, end);

  useEffect(() => {
    if (unsafeCurrent !== currentPage) {
      setCurrent(currentPage);
    }
  }, [currentPage, unsafeCurrent]);

  return {
    totalCount,
    currentPage,
    currentItems,
    totalPages,
    paginate,
    itemsPerPage,
  };
};
