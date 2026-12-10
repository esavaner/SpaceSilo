import { type StyleProp, type ViewStyle } from 'react-native';
import styled from 'styled-components/native';
import { Text, theme } from '@repo/shared/native';
import { useServerContext } from '@/providers/ServerProvider';

export type ItemBadgeProps = {
  label: string;
  accent?: boolean;
  brand?: boolean;
  style?: StyleProp<ViewStyle>;
};

const Pill = styled.View<{ $accent: boolean }>`
  flex-shrink: 1;
  max-width: 100%;
  padding: ${theme.spacing[100]} ${theme.spacing[200]};
  border: ${theme.borderWeight[25]} solid
    ${({ $accent }) => ($accent ? theme.colors.primary.default : theme.colors.neutral.base)};
  border-radius: ${theme.radius.full};
  background-color: ${({ $accent }) => ($accent ? theme.colors.surface.stronger : theme.colors.surface.weak)};
`;

export const ItemBadge = ({ label, accent = false, brand = false, style }: ItemBadgeProps) => (
  <Pill $accent={accent} style={style}>
    <Text.Caption
      color={accent || brand ? theme.colors.primary.default : theme.colors.text.secondary}
      numberOfLines={1}
    >
      {label}
    </Text.Caption>
  </Pill>
);

export const ServerBadge = ({
  serverId,
  label,
  style,
}: {
  serverId: string;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) => {
  const { servers } = useServerContext();

  if (servers.length <= 1) {
    return null;
  }

  const server = servers.find((connection) => connection.id === serverId);
  if (!server) {
    return null;
  }

  const serverLabel = server.label || label?.trim();

  return serverLabel ? <ItemBadge label={serverLabel} style={style} /> : null;
};
