import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

const STORE_DIRECTORY = 'SpaceSilo';

export const getAppDocumentFile = (filename: string) => {
  const directory = new Directory(Paths.document, STORE_DIRECTORY);
  return { directory, file: new File(directory, filename) };
};

export const readAppDocumentTextSync = (filename: string): string | null => {
  if (Platform.OS === 'web') return null;
  try {
    const { file } = getAppDocumentFile(filename);
    return file.exists ? file.textSync() : null;
  } catch (error) {
    console.error(`Failed to read ${filename}`, error);
    return null;
  }
};

export const writeAppDocumentText = (filename: string, content: string): boolean => {
  if (Platform.OS === 'web') return true;
  try {
    const { directory, file } = getAppDocumentFile(filename);
    directory.create({ intermediates: true, idempotent: true });
    file.writeSync(content);
    return true;
  } catch (error) {
    console.error(`Failed to persist ${filename}`, error);
    return false;
  }
};
