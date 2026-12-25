import Svg, { Circle, Path } from 'react-native-svg';
import { useThemeColors } from '../config/theme';

export function BrandMark({ size, ringColor }: { size: number; ringColor?: string }) {
  const { base, primary } = useThemeColors();
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      <Path
        fill={ringColor ?? primary.inverted}
        d="M15 72C-6 74 -1 61 15 52V58Q-2 70 15 66ZM85 30C105 27 103 40 85 50V43Q102 33 85 36Z"
      />
      <Path fill={base.yellow[600]} d="M15 26Q15 18 23 18H39C45 18 46 26 52 26H77Q85 26 85 34V72H15Z" />
      <Path fill={base.blue[100]} d="M25 34L69 20Q73 19 74 23L81 49L28 63Z" />
      <Path
        fill={base.yellow[400]}
        d="M15 47Q15 39 23 39H44C50 39 51 33 57 33H77Q85 33 85 41V74Q85 82 77 82H23Q15 82 15 74Z"
      />
      <Path fill={base.blue[700]} d="M15 66C36 64 68 53 85 43V50C67 60 35 70 15 72Z" />
      <Circle fill={base.red[500]} cx={66} cy={55.5} r={7.5} />
    </Svg>
  );
}
