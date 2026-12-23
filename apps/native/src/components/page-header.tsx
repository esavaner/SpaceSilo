import { Button, Icon, Input, InputIconButton, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { useIsFocused } from 'expo-router';
import { Fragment, useContext, useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Platform, useWindowDimensions, View } from 'react-native';
import styled from 'styled-components/native';
import { NavigationToggleContext, TvNavigation } from './navigation';

const Bar = styled.View`
  flex-direction: row;
  align-items: center;
  min-height: ${Platform.isTV ? '72px' : '60px'};
  padding: ${theme.spacing[150]} ${Platform.isTV ? theme.spacing[800] : theme.spacing[400]};
  gap: ${Platform.isTV ? theme.spacing[200] : theme.spacing[100]};
`;

const Field = styled.View`
  flex: 1;
  min-width: 0;
  max-width: ${Platform.isTV ? 'none' : '480px'};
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
  const colors = useThemeColors();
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
  const canCancel = canGoBack && !!cancel;
  useEffect(() => {
    if (Platform.OS !== 'web' || !canCancel) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"], [aria-expanded="true"][aria-haspopup]')) return;
      handleBack();
    };
    // React Native Web inputs stop propagation of keydown events.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [canCancel]);

  const leading = expanded ? { label: t('nav.closeSearch'), onPress: closeSearch } : back;
  return (
    <>
      <Bar>
        {Platform.isTV ? (
          <TvNavigation />
        ) : navigation && !expanded && !selection && split !== 'second' ? (
          <Button
            isIcon
            size="large"
            variant="tertiary"
            accessibilityLabel={t('nav.toggle')}
            title={t('nav.toggle')}
            accessibilityState={{ expanded: navigation.open }}
            onPress={navigation.toggle}
          >
            <Icon.PanelLeft size={21} aria-hidden />
          </Button>
        ) : null}
        {selection ? (
          <Fragment key="selection">
            <Button
              isIcon
              size="large"
              variant="tertiary"
              onPress={selection.onClear}
              accessibilityLabel={t('clearSelection')}
            >
              <Icon.X size={21} aria-hidden />
            </Button>
            <Text weight={700} numberOfLines={1} style={{ flex: 1 }} accessibilityLiveRegion="polite">
              {selection.label}
            </Text>
            {selection.actions}
          </Fragment>
        ) : (
          <Fragment key="page">
            {leading?.label && (
              <Button
                center
                isIcon
                size="large"
                variant="tertiary"
                onPress={leading.onPress}
                accessibilityLabel={leading.label}
                title={leading.label}
              >
                <Icon.ArrowLeft size={21} aria-hidden />
              </Button>
            )}
            {!expanded && !Platform.isTV && (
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
            {Platform.isTV && !search && <View style={{ flex: 1 }} />}
            {search &&
              (compact && !expanded ? (
                <Button
                  isIcon
                  size="large"
                  variant="tertiary"
                  accessibilityLabel={search.label}
                  disabled={search.disabled}
                  onPress={() => setEditing(true)}
                >
                  <Icon.Search size={21} aria-hidden />
                </Button>
              ) : (
                <Field>
                  <Input
                    hideLabel
                    autoFocus={expanded && editing}
                    disabled={search.disabled}
                    label={search.label}
                    placeholder={search.label}
                    value={search.value}
                    returnKeyType="search"
                    onChangeText={(value) => {
                      setEditing(compact && !value);
                      search.onChangeText(value);
                    }}
                    leftIcon={<Icon.Search size={18} color={colors.text.secondary} aria-hidden />}
                    iconComponent={
                      search.value ? (
                        <InputIconButton
                          accessibilityLabel={t('files.clearSearch')}
                          onPress={() => {
                            setEditing(compact);
                            search.onChangeText('');
                          }}
                        >
                          <Icon.X size={18} aria-hidden />
                        </InputIconButton>
                      ) : undefined
                    }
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
