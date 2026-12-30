import { useEffect } from 'react';
import { Modal, Platform, type ModalProps } from 'react-native';
import { ModalSurface } from './modal-surface';

type Props = Pick<
  ModalProps,
  'children' | 'accessibilityLabel' | 'aria-labelledby' | 'animationType' | 'onShow' | 'supportedOrientations'
> & { onRequestClose: () => void };

let locks = 0;
let previousOverflow = '';

// A drawer or picker can open over another dialog. Only the last one to close restores scrolling.
export function FullScreenModal({ children, ...props }: Props) {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (locks++ === 0) {
      previousOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    return () => {
      if (--locks === 0) document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <Modal
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      hardwareAccelerated
      animationType="none"
      {...props}
    >
      <ModalSurface>{children}</ModalSurface>
    </Modal>
  );
}
