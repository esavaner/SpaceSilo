import { useContext, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import { Button, Icon, theme, useThemeColors } from '@repo/shared/native';
import { NavigationToggleContext } from '@/components/navigation';

const BG_COLOR = theme.colors.surface.weak;

const Layout = styled.View`
  position: relative;
  flex: 1;
  background-color: ${BG_COLOR};
`;

const Content = styled.View<{ $fill?: boolean; $noMaxWidth?: boolean; $padded?: boolean }>`
  background-color: ${BG_COLOR};
  align-self: center;
  max-width: ${({ $noMaxWidth }) => ($noMaxWidth ? 'none' : `${theme.breakpointNumbers.xl}px`)};
  width: 100%;
  padding: ${({ $padded }) => ($padded ? `${theme.spacing[400]} ${theme.spacing[300]}` : '1px')};
  gap: ${theme.spacing[200]};
  flex: ${({ $fill }) => ($fill ? '1' : '0 0 auto')};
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
  padding: ${theme.spacing[300]};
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

const Body = styled.View`
  flex: 1;
  z-index: ${theme.zIndex.base};
`;

type Props = ComponentProps<typeof ScrollView> & {
  children?: ReactNode;
  header?: ReactNode;
  scrollable?: boolean;
  scrollerRef?: RefObject<ScrollView | null>;
  noMaxWidth?: boolean;
};

export const BaseLayout = ({ children, header, scrollable = true, noMaxWidth, scrollerRef, ...props }: Props) => {
  const navigation = useContext(NavigationToggleContext);
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  const content = (
    <Content $fill={!scrollable} $noMaxWidth={noMaxWidth} $padded={width >= theme.breakpointNumbers.sm}>
      {children}
    </Content>
  );

  return (
    <Layout>
      {header || navigation ? (
        <Header>
          {navigation ? (
            <Button
              variant="tertiary"
              accessibilityLabel={t('navigation.toggle')}
              accessibilityState={{ expanded: navigation.open }}
              onPress={navigation.toggle}
            >
              <Icon.Menu color={colors.text.default} aria-hidden />
            </Button>
          ) : null}
          {header}
        </Header>
      ) : null}

      {/* RN Modal touches bubble through React ancestors; "never" would eat the first tap while typing in one. */}
      {scrollable ? (
        <Scroller ref={scrollerRef} keyboardShouldPersistTaps="handled" {...props}>
          {content}
        </Scroller>
      ) : (
        <Body>{content}</Body>
      )}
    </Layout>
  );
};
