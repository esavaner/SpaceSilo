import * as Icon from './icon-set';

export { Icon };
export { LucideProvider as IconProvider, type LucideIcon } from 'lucide-react-native';

export const toastIcons = {
  success: Icon.CircleCheckBig,
  error: Icon.OctagonExclamationPoint,
  warning: Icon.TriangleExclamationPoint,
  info: Icon.Info,
  loading: Icon.RefreshCw,
};
