import { BlurTargetView } from 'expo-blur';
import { createContext, useContext, useRef, type PropsWithChildren, type RefObject } from 'react';
import { Platform, type ViewInstance } from 'react-native';

type Target = RefObject<ViewInstance | null>;
const Surface = createContext<{ target?: Target; behind?: Target }>({});

// Each Android dialog has its own window. Nested drawers need the surface behind that window.
export function ModalSurface({ children }: PropsWithChildren) {
  const { target: behind } = useContext(Surface);
  const target = useRef<ViewInstance>(null);
  if (Platform.OS !== 'android' || Platform.isTV || Platform.Version < 31) return children;
  return (
    <Surface.Provider value={{ target, behind }}>
      <BlurTargetView ref={target} style={{ flex: 1 }}>
        {children}
      </BlurTargetView>
    </Surface.Provider>
  );
}

export const useBackdropTarget = () => useContext(Surface).behind;
