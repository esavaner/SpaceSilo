import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { View } from 'react-native';

// tvOS Modal dismisses before onRequestClose, and FullWindowOverlay moves
// focus outside the React root that listens for Siri Remote gestures. Mount
// the viewer above the tabs inside that root so Menu can dismiss one layer.
const ViewerContext = createContext<((viewer: ReactNode) => void) | null>(null);

export function AppleTVViewerHost({ children }: { children: ReactNode }) {
  const [viewer, setViewer] = useState<ReactNode>(null);
  return (
    <ViewerContext.Provider value={setViewer}>
      {children}
      {viewer && (
        <View accessibilityViewIsModal style={{ position: 'absolute', inset: 0 }}>
          {viewer}
        </View>
      )}
    </ViewerContext.Provider>
  );
}

export function AppleTVViewer({ children }: { children: ReactNode }) {
  const show = useContext(ViewerContext);
  useLayoutEffect(() => {
    show?.(children);
    return () => show?.(null);
  }, [children, show]);
  return null;
}
