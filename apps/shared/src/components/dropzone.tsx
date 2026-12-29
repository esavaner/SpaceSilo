import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Platform, View, type PressableProps, type ViewProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { pressableFocus } from './component-utils';
import { focusOutline, theme } from '../config/theme';

const Target = styled.Pressable<{ $active: boolean }>`
  width: 100%;
  min-height: 120px;
  align-items: center;
  justify-content: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[600]};
  border-radius: ${theme.radius[300]};
  border: ${theme.borderWeight[50]} dashed
    ${({ $active }) => ($active ? theme.colors.primary.inverted : theme.colors.neutral.base)};
  background-color: ${({ $active }) => ($active ? theme.colors.surface.stronger : theme.colors.surface.weak)};

  ${({ disabled }) =>
    !disabled &&
    css`
      cursor: pointer;

      ${focusOutline()}
    `}
`;

type Props = Omit<PressableProps, 'children' | 'style'> & {
  children: ReactNode;
  /** On web the same callback receives dropped files and files from the browser picker. Native uses onPress. */
  onWebFiles?: (files: File[]) => void;
  accept?: string;
  style?: ViewProps['style'];
};

export const Dropzone = ({ children, disabled, onWebFiles, accept, onPress, ...props }: Props) => {
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const press = Platform.OS === 'web' && onWebFiles ? () => inputRef.current?.click() : onPress;
  const interactive = !!press || !!props.onLongPress;
  const target = (
    <Target
      accessibilityRole={interactive ? 'button' : undefined}
      {...props}
      onPress={press}
      $active={dragActive}
      disabled={disabled}
      {...pressableFocus(interactive && !disabled, props)}
    >
      {children}
    </Target>
  );

  if (Platform.OS !== 'web' || !onWebFiles) return target;

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (!disabled) onWebFiles(Array.from(event.dataTransfer.files));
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
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple
          disabled={!!disabled}
          onChange={(event) => {
            onWebFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }}
          style={{ display: 'none' }}
        />
      </div>
    </View>
  );
};
