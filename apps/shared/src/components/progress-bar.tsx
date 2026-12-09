import type { ViewProps } from 'react-native';
import styled from 'styled-components/native';
import { theme } from '../config/theme';

const Track = styled.View`
  overflow: hidden;
  width: 100%;
  height: ${theme.spacing[100]};
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.surface.medium};
`;

const Fill = styled.View<{ $progress: number }>`
  width: ${({ $progress }) => `${$progress}%`};
  height: 100%;
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.primary.default};
`;

type Props = Omit<ViewProps, 'children'> & {
  label: string;
  value: number;
};

export const ProgressBar = ({ label, value, ...props }: Props) => {
  const progress = Math.max(0, Math.min(100, value));
  return (
    <Track
      {...props}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: progress }}
    >
      <Fill $progress={progress} />
    </Track>
  );
};
