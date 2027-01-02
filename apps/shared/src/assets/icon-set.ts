import { Cloud as CloudOutline, Star as StarOutline, useLucideContext, type LucideIcon } from 'lucide-react-native';
import { createElement, forwardRef, type ComponentProps } from 'react';
import type Svg from 'react-native-svg';

export {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Ban,
  Bell,
  CalendarDays,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  CircleCheckBig,
  CloudAlert,
  CloudOff,
  CloudUpload,
  Code,
  Columns2,
  Copy,
  DatabaseBackup,
  Dot,
  Download,
  Ellipsis,
  EllipsisVertical,
  Eye,
  EyeOff,
  FileText,
  Filter,
  Fingerprint,
  Folder,
  FolderInput,
  HardDrive,
  History,
  Image,
  Info,
  Languages,
  LogIn,
  Music,
  OctagonExclamationPoint,
  Paperclip,
  PanelLeft,
  Pause,
  PenLine,
  Pencil,
  PencilLine,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  Rows2,
  Search,
  Server,
  Settings,
  Share,
  Smartphone,
  Trash,
  Undo2,
  TriangleExclamationPoint,
  Unlink,
  Unplug,
  User,
  Users,
  X,
} from 'lucide-react-native';

function filledIcon(Icon: LucideIcon): LucideIcon {
  return forwardRef<Svg, ComponentProps<LucideIcon>>(function FilledIcon(props, ref) {
    const context = useLucideContext();
    const color = props.color ?? context.color;
    const iconProps = { ...props, ref, color, fill: props.fill ?? color };
    return createElement(Icon, iconProps);
  });
}

export const Cloud = filledIcon(CloudOutline);
export const Star = filledIcon(StarOutline);
export { StarOutline };
