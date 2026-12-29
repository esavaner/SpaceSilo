import { Fragment, createContext, useCallback, useContext, useRef, useState, type PropsWithChildren } from 'react';

type ContextType = {
  openModal: (modal: React.ReactNode) => void;
  closeModal: () => void;
  currentModal?: React.ReactNode;
  isClosing: boolean;
  completeClose: () => void;
};

export const ModalContext = createContext<ContextType | undefined>(undefined);

export const ModalProvider = ({ children }: PropsWithChildren) => {
  const [state, setState] = useState<{ currentModal: React.ReactNode; id: number; isClosing: boolean }>();
  const nextId = useRef(0);

  const openModal = useCallback((modal: React.ReactNode) => {
    const id = nextId.current++;
    setState({ currentModal: <Fragment key={id}>{modal}</Fragment>, id, isClosing: false });
  }, []);

  const id = state?.id;
  const closeModal = useCallback(() => {
    setState((current) => {
      // Launchers can capture closeModal before opening. Saves inside a dialog belong to that dialog alone.
      if (!current || current.isClosing || (id !== undefined && current.id !== id)) return current;
      return { ...current, isClosing: true };
    });
  }, [id]);

  const completeClose = useCallback(() => {
    setState((current) => (current?.id === id && current?.isClosing ? undefined : current));
  }, [id]);

  return (
    <ModalContext.Provider
      value={{ openModal, closeModal, currentModal: state?.currentModal, isClosing: !!state?.isClosing, completeClose }}
    >
      {children}
      {state?.currentModal}
    </ModalContext.Provider>
  );
};

export const useModal = () => {
  const context = useContext(ModalContext);
  if (!context) {
    throw new Error('Error from Modal context api');
  }
  return context;
};
