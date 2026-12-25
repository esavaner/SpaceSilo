import Svg, { Path } from 'react-native-svg';
import { perch, perchViewBox } from '../assets/perch';
import { lightColors } from '../config/colors';
import { useThemeColors } from '../config/theme';

export function BrandMark({ size, onLight = false }: { size: number; onLight?: boolean }) {
  const theme = useThemeColors();
  const colors = onLight ? lightColors.perch : theme.perch;
  return (
    <Svg width={size} height={size} viewBox={perchViewBox} aria-hidden accessible={false}>
      <Path fill={colors.body} d={perch.body} />
      <Path fill={colors.breast} d={perch.breast} />
      <Path fill={colors.wing} d={perch.wing} />
      <Path fill={colors.eye} d={perch.eye} />
      <Path fill={colors.shelf} d={perch.shelf} />
    </Svg>
  );
}
