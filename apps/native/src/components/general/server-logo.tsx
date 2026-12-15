import CoreLogo from '@/assets/images/database.svg';
import { Image } from 'expo-image';

export const ServerLogo = ({ size = 18 }: { size?: number }) => (
  <Image source={CoreLogo} style={{ width: size, height: size }} contentFit="contain" />
);
