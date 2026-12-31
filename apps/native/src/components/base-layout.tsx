import { isTV } from '@/tv';
import { type ComponentProps, type ReactNode, type RefObject } from 'react';
import { Platform, ScrollView, type ScrollViewInstance, useWindowDimensions, View } from 'react-native';
import styled from 'styled-components/native';
import { theme } from '@repo/shared/native';
import { PageHeader, type PageHeaderProps } from './page-header';
import { KeyboardPage } from './full-screen-page';
import { usePageRefresh } from '@/components/page-refresh';
import type { PageRefresh } from '@/lib/page-refresh';

const BG_COLOR = theme.colors.surface.weak;

const Layout = styled.View`
  position: relative;
  flex: 1;
  background-color: ${BG_COLOR};
  padding: ${isTV() ? `${theme.spacing[400]} ${theme.spacing[600]} ${theme.spacing[600]}` : '0px'};
`;

const Content = styled.View<{ $noMaxWidth?: boolean; $wide: boolean; $list?: boolean }>`
  background-color: ${BG_COLOR};
  align-self: center;
  max-width: ${({ $noMaxWidth }) => ($noMaxWidth ? 'none' : `${theme.breakpointNumbers.xl}px`)};
  width: 100%;
  padding: ${({ $noMaxWidth, $list, $wide }) => {
    // Gallery tiles and file lists use their own edge spacing.
    if ($noMaxWidth || $list) return $wide ? `${theme.spacing[400]} ${theme.spacing[300]}` : '1px';
    const inset = $wide ? theme.spacing[600] : theme.spacing[400];
    return `${inset} ${inset} ${theme.spacing[800]}`;
  }};
  gap: ${({ $noMaxWidth, $list }) => ($noMaxWidth || $list ? theme.spacing[200] : theme.spacing[400])};
  flex: ${({ $list }) => ($list ? '1' : '0 0 auto')};
`;

const Header = styled.View`
  z-index: ${theme.zIndex.raised};
  background-color: ${theme.colors.surface.weak};
`;

const Scroller = styled.ScrollView`
  position: relative;
  flex: 1;
  background-color: ${BG_COLOR};
`;

type Props = ComponentProps<typeof ScrollView> &
  PageHeaderProps & {
    children?: ReactNode;
    subheader?: ReactNode;
    scrollOverlay?: ReactNode;
    refresh?: PageRefresh;
    refreshing?: boolean;
    renderList?: (refreshControl: ComponentProps<typeof ScrollView>['refreshControl']) => ReactNode;
    scrollerRef?: RefObject<ScrollViewInstance | null>;
    noMaxWidth?: boolean;
  };

export const BaseLayout = ({
  children,
  title,
  search,
  back,
  options,
  action,
  selection,
  split,
  active,
  subheader,
  scrollOverlay,
  refresh,
  refreshing,
  renderList,
  noMaxWidth,
  scrollerRef,
  ...props
}: Props) => {
  const { width } = useWindowDimensions();
  const { refreshButton, refreshControl } = usePageRefresh(refresh, refreshing);
  const scroller = !renderList && (
    <Scroller
      ref={scrollerRef}
      {...(Platform.OS === 'web' && isTV() && { dataSet: { tvScroll: 'true' } })}
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      refreshControl={refreshControl}
      {...props}
    >
      <Content $noMaxWidth={noMaxWidth} $wide={width >= theme.breakpointNumbers.sm}>
        {children}
      </Content>
    </Scroller>
  );

  return (
    <Layout>
      <Header>
        <PageHeader
          title={title}
          search={search}
          back={back}
          options={options}
          action={action}
          selection={selection}
          split={split}
          active={active}
          refreshButton={refreshButton}
        />
        {subheader}
      </Header>

      {/* RN Modal touches bubble through React ancestors; "never" would eat the first tap while typing in one. */}
      {renderList ? (
        <Content $list $noMaxWidth={noMaxWidth} $wide={width >= theme.breakpointNumbers.sm}>
          {renderList(refreshControl)}
        </Content>
      ) : (
        <KeyboardPage>
          {scrollOverlay ? (
            <View style={{ flex: 1, overflow: 'hidden' }}>
              {scroller}
              {scrollOverlay}
            </View>
          ) : (
            scroller
          )}
        </KeyboardPage>
      )}
    </Layout>
  );
};
