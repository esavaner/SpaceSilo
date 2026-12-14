import { useFileList } from '@/hooks/useFileList';
import { router, usePathname } from 'expo-router';
import { createContext, useContext } from 'react';

type FilesContextType = ReturnType<typeof useFileList>;

export const FilesContext = createContext<FilesContextType | undefined>(undefined);

type FilesProviderProps = {
  children: React.ReactNode;
};

export const FilesProvider = ({ children }: FilesProviderProps) => {
  // The provider stays mounted for modals. Group changes on other tabs must not load folders.
  const pathname = usePathname();
  const fileList = useFileList({
    enabled: pathname === '/files',
    onPathChange: (path) => router.setParams({ path }),
    onFileSelect: (fileUri, groupId, serverId) =>
      router.push({ pathname: '/view', params: { fileUri, groupId, serverId } }),
  });

  return <FilesContext.Provider value={fileList}>{children}</FilesContext.Provider>;
};

export const useFilesContext = () => {
  const context = useContext(FilesContext);
  if (!context) {
    throw new Error('useFiles must be used within a FilesProvider');
  }
  return context;
};
