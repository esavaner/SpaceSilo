import { Children, type ReactNode } from 'react';
import { IconProvider } from '../assets/icons';
import { TextProvider } from './text';

// Let nested text and icons inherit the label color. Only bare strings and numbers need wrapping.
export const labelContent = (color: string, children: ReactNode, renderText: (text: string | number) => ReactNode) => (
  <TextProvider color={color}>
    <IconProvider color={color}>
      {Children.map(children, (child) =>
        typeof child === 'string' || typeof child === 'number' ? renderText(child) : child
      )}
    </IconProvider>
  </TextProvider>
);
