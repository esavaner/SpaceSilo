import { isTV, webTVKey } from '@/tv';
import { Button, Icon, IconButton, SearchInput, Text, theme, useModal } from '@repo/shared/native';
import { useIsFocused } from 'expo-router';
import { Fragment, useContext, useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Platform, useWindowDimensions, View } from 'react-native';
import styled from 'styled-components/native';
import { NavigationToggleContext, TvNavigation } from './navigation';

const Bar = styled.View`
  flex-direction: row;
  align-items: center;
  min-height: ${isTV() ? '72px' : '60px'};
  padding: ${theme.spacing[150]} ${isTV() ? theme.spacing[800] : theme.spacing[400]};
  gap: ${isTV() ? theme.spacing[200] : theme.spacing[100]};
`;

const Field = styled.View`
  flex: 1;
  min-width: 0;
  max-width: ${isTV() ? 'none' : '480px'};
`;

type HeaderSearch = {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  disabled?: boolean;
  results?: ReactNode;
};

export type PageHeaderProps = {
  title: string;
  search?: HeaderSearch;
  back?: { label?: string; onPress: () => void };
  options?: ReactNode;
  action?: ReactNode;
  selection?: { label: string; onClear: () => void; actions: ReactNode };
  split?: 'first' | 'second';
  active?: boolean;
};

export function AddButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const compact = useWindowDimensions().width < theme.breakpointNumbers.sm;
  return (
    <Button
      size="large"
      isIcon={compact}
      accessibilityLabel={label}
      title={label}
      disabled={disabled}
      onPress={onPress}
    >
      <Icon.Plus size={21} aria-hidden />
      {!compact && label}
    </Button>
  );
}

export function PageHeader({
  title,
  search,
  back,
  options,
  action,
  selection,
  split,
  active = true,
  refreshButton,
}: PageHeaderProps & { refreshButton?: ReactNode }) {
  const { t } = useTranslation();
  const navigation = useContext(NavigationToggleContext);
  const { width } = useWindowDimensions();
  const focused = useIsFocused();
  const { currentModal } = useModal();
  const compact = !!split || width < theme.breakpointNumbers.sm;
  const [editing, setEditing] = useState(false);
  const expanded = !!search && compact && (editing || !!search.value);
  const closeSearch = () => {
    search?.onChangeText('');
    setEditing(false);
  };
  const cancel = selection?.onClear ?? (expanded || search?.value ? closeSearch : undefined);
  const handleBack = useEffectEvent(() => (cancel ?? back?.onPress)?.());
  const canGoBack = focused && active && !currentModal && !!(cancel || back);
  useEffect(() => {
    if (!canGoBack || Platform.OS === 'web') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });
    return () => subscription.remove();
  }, [canGoBack]);
  const tv = isTV();
  const canCancel = canGoBack && (tv || !!cancel);
  useEffect(() => {
    if (Platform.OS !== 'web' || !canCancel) return;
    const onKey = (event: KeyboardEvent) => {
      if (tv ? webTVKey(event) !== 'back' : event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"], [aria-expanded="true"][aria-haspopup]')) return;
      if (tv) {
        event.preventDefault();
        if (event.repeat) return;
      }
      handleBack();
    };
    // React Native Web inputs stop propagation of keydown events.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [canCancel, tv]);

  const leading = expanded ? { label: t('nav.closeSearch'), onPress: closeSearch } : back;
  return (
    <>
      <Bar>
        {tv ? (
          <TvNavigation />
        ) : navigation && !expanded && !selection && split !== 'second' ? (
          <IconButton
            icon={Icon.PanelLeft}
            size="large"
            accessibilityLabel={t('nav.toggle')}
            accessibilityState={{ expanded: navigation.open }}
            onPress={navigation.toggle}
          />
        ) : null}
        {selection ? (
          <Fragment key="selection">
            <IconButton
              icon={Icon.X}
              size="large"
              onPress={selection.onClear}
              accessibilityLabel={t('clearSelection')}
            />
            <Text weight={700} numberOfLines={1} style={{ flex: 1 }} accessibilityLiveRegion="polite">
              {selection.label}
            </Text>
            {selection.actions}
          </Fragment>
        ) : (
          <Fragment key="page">
            {leading?.label && (
              <IconButton
                icon={Icon.ArrowLeft}
                center
                size="large"
                onPress={leading.onPress}
                accessibilityLabel={leading.label}
              />
            )}
            {!expanded && !tv && (
              <Text.L
                role="heading"
                aria-level={1}
                weight={700}
                numberOfLines={1}
                style={{ flex: 1 }}
                accessibilityLabel={title}
              >
                {title}
              </Text.L>
            )}
            {tv && !search && <View style={{ flex: 1 }} />}
            {search &&
              (compact && !expanded ? (
                <IconButton
                  icon={Icon.Search}
                  size="large"
                  accessibilityLabel={search.label}
                  disabled={search.disabled}
                  onPress={() => setEditing(true)}
                />
              ) : (
                <Field>
                  <SearchInput
                    clearLabel={t('files.clearSearch')}
                    autoFocus={expanded && editing}
                    disabled={search.disabled}
                    label={search.label}
                    value={search.value}
                    onChangeText={(value) => {
                      setEditing(compact && !value);
                      search.onChangeText(value);
                    }}
                  />
                </Field>
              ))}
            {options}
            {!expanded && refreshButton}
            {!expanded && action}
          </Fragment>
        )}
      </Bar>
      {!selection && search?.results}
    </>
  );
}
