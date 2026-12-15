import { useContext, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, type ScrollViewInstance, useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import { Button, Icon, theme } from '@repo/shared/native';
import { NavigationToggleContext } from '@/components/navigation';
import { KeyboardPage } from './full-screen-page';
import { usePageRefresh } from '@/components/page-refresh';
import type { PageRefresh } from '@/lib/page-refresh';

const BG_COLOR = theme.colors.surface.weak;

const Layout = styled.View`
  position: relative;
  flex: 1;
  background-color: ${BG_COLOR};
`;

const Content = styled.View<{ $noMaxWidth?: boolean; $padded?: boolean; $list?: boolean }>`
  background-color: ${BG_COLOR};
  align-self: center;
  max-width: ${({ $noMaxWidth }) => ($noMaxWidth ? 'none' : `${theme.breakpointNumbers.xl}px`)};
  width: 100%;
  padding: ${({ $padded }) => ($padded ? `${theme.spacing[400]} ${theme.spacing[300]}` : '1px')};
  gap: ${theme.spacing[200]};
  flex: ${({ $list }) => ($list ? '1' : '0 0 auto')};
`;

const Header = styled.View`
  z-index: ${theme.zIndex.raised};
  border-bottom-width: ${theme.borderWeight[25]};
  border-bottom-color: ${theme.colors.neutral.base};
  background-color: ${theme.colors.surface.default};
  flex-direction: row;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]};
`;

export const BaseLayoutHeaderActions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[200]};
  max-width: 100%;
  margin-left: auto;
`;

const Scroller = styled.ScrollView`
  position: relative;
  flex: 1;
  background-color: ${BG_COLOR};
`;

type Props = ComponentProps<typeof ScrollView> & {
  children?: ReactNode;
  header?: ReactNode | ((refreshButton: ReactNode) => ReactNode);
  refresh?: PageRefresh;
  refreshing?: boolean;
  renderList?: (refreshControl: ComponentProps<typeof ScrollView>['refreshControl']) => ReactNode;
  scrollerRef?: RefObject<ScrollViewInstance | null>;
  noMaxWidth?: boolean;
};

export const BaseLayout = ({
  children,
  header,
  refresh,
  refreshing,
  renderList,
  noMaxWidth,
  scrollerRef,
  ...props
}: Props) => {
  const navigation = useContext(NavigationToggleContext);
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { refreshButton, refreshControl } = usePageRefresh(refresh, refreshing);

  return (
    <Layout>
      {header || navigation || refreshButton ? (
        <Header>
          {navigation ? (
            <Button
              isIcon
              variant="tertiary"
              accessibilityLabel={t('nav.toggle')}
              accessibilityState={{ expanded: navigation.open }}
              onPress={navigation.toggle}
            >
              <Icon.Menu aria-hidden />
            </Button>
          ) : null}
          {typeof header === 'function' ? (
            header(refreshButton)
          ) : (
            <>
              {header}
              {refreshButton && <BaseLayoutHeaderActions>{refreshButton}</BaseLayoutHeaderActions>}
            </>
          )}
        </Header>
      ) : null}

      {/* RN Modal touches bubble through React ancestors; "never" would eat the first tap while typing in one. */}
      {renderList ? (
        <Content $list $noMaxWidth={noMaxWidth} $padded={width >= theme.breakpointNumbers.sm}>
          {renderList(refreshControl)}
        </Content>
      ) : (
        <KeyboardPage>
          <Scroller
            ref={scrollerRef}
            automaticallyAdjustKeyboardInsets
            keyboardShouldPersistTaps="handled"
            refreshControl={refreshControl}
            {...props}
          >
            <Content $noMaxWidth={noMaxWidth} $padded={width >= theme.breakpointNumbers.sm}>
              {children}
            </Content>
          </Scroller>
        </KeyboardPage>
      )}
    </Layout>
  );
};
