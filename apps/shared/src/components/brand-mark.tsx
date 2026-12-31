import { Image } from 'react-native';
import perch from '../assets/brand/perch.png';

export function BrandMark({ size }: { size: number }) {
  return <Image source={perch} alt="" aria-hidden style={{ width: size, height: size }} />;
}
