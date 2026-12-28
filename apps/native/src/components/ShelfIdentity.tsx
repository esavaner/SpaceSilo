import type { ShelfResponse } from '@repo/shared/common';
import { Icon, Text, theme, useThemeColors } from '@repo/shared/native';
import styled from 'styled-components/native';
import { ItemDetails, Row, SecondaryText } from './layout';

const Tile = styled.View`
  width: ${theme.spacing[1200]};
  height: ${theme.spacing[1200]};
  border-radius: ${theme.radius[400]};
  align-items: center;
  justify-content: center;
`;

const Tint = styled.View`
  position: absolute;
  width: 100%;
  height: 100%;
  border-radius: ${theme.radius[400]};
  opacity: 0.16;
`;

const Marker = styled.View`
  position: absolute;
  bottom: 0;
  right: 0;
  width: ${theme.spacing[400]};
  height: ${theme.spacing[400]};
  border: ${theme.borderWeight[50]} solid ${theme.colors.surface.weak};
  border-radius: ${theme.radius.full};
`;

type Props = {
  shelf: Pick<ShelfResponse, 'name' | 'personal' | 'color'>;
  subtitle?: string;
  large?: boolean;
};

export function ShelfIdentity({ shelf, subtitle, large }: Props) {
  const colors = useThemeColors();
  const ShelfIcon = shelf.personal ? Icon.User : Icon.Users;
  const Title = large ? Text.H2 : Text.M;
  return (
    <Row style={{ flex: 1 }}>
      <Tile aria-hidden>
        <Tint style={{ backgroundColor: shelf.color || colors.primary.default }} />
        <ShelfIcon color={colors.text.default} size={24} />
        {shelf.color ? <Marker style={{ backgroundColor: shelf.color }} /> : null}
      </Tile>
      <ItemDetails>
        <Title weight={large ? 600 : 700} numberOfLines={large ? undefined : 2}>
          {shelf.name}
        </Title>
        {subtitle ? <SecondaryText numberOfLines={2}>{subtitle}</SecondaryText> : null}
      </ItemDetails>
    </Row>
  );
}

export function ShelfSummary({ shelf }: { shelf: Props['shelf'] & { id: string } }) {
  return (
    <Row>
      <ShelfIdentity shelf={shelf} subtitle={`#${shelf.id}`} />
    </Row>
  );
}
