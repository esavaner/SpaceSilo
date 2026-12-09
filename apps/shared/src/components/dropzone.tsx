import { useState, type DragEvent, type ReactNode } from 'react';
import { Platform, View, type PressableProps, type ViewProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { outlineOffset, theme } from '../config/theme';

const Target = styled.Pressable<{ $active: boolean }>`
  width: 100%;
  min-height: 120px;
  align-items: center;
  justify-content: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[600]};
  border-radius: ${theme.radius[300]};
  border: ${theme.borderWeight[50]} dashed
    ${({ $active }) => ($active ? theme.colors.border.primary.default : theme.colors.border.default)};
  background-color: ${({ $active }) => ($active ? theme.colors.surface.stronger : theme.colors.surface.weak)};

  ${({ disabled }) =>
    !disabled &&
    css`
      cursor: pointer;

      &:focus-visible {
        outline: 2px solid ${theme.colors.border.input.active};
        ${outlineOffset('2px')}
      }
    `}
`;

type Props = Omit<PressableProps, 'children' | 'style'> & {
  children: ReactNode;
  onFilesDrop?: (files: File[]) => void;
  style?: ViewProps['style'];
};

export const Dropzone = ({ children, disabled, onFilesDrop, ...props }: Props) => {
  const [dragActive, setDragActive] = useState(false);
  const target = (
    <Target {...props} $active={dragActive} disabled={disabled}>
      {children}
    </Target>
  );

  if (Platform.OS !== 'web' || !onFilesDrop) return target;

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (!disabled) onFilesDrop(Array.from(event.dataTransfer.files));
  };

  return (
    <View style={{ width: '100%' }}>
      <div
        onDragEnter={(event) => {
          event.preventDefault();
          if (!disabled) setDragActive(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
        style={{ width: '100%' }}
      >
        {target}
      </div>
    </View>
  );
};
