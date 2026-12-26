import { Icon, type LucideIcon } from '@repo/shared/native';

export const routeIcons = {
  gallery: Icon.Image,
  files: Icon.Folder,
  notes: Icon.FileText,
  trash: Icon.Trash,
  sharing: Icon.Share,
  notifications: Icon.Bell,
  sync: Icon.RefreshCw,
  backups: Icon.DatabaseBackup,
  settings: Icon.Settings,
  components: Icon.Code,
  connections: Icon.Server,
} satisfies Record<string, LucideIcon>;

export type AppRoute = keyof typeof routeIcons;
export const routes = Object.keys(routeIcons) as readonly AppRoute[];
export const tvRoutes: readonly AppRoute[] = ['gallery', 'connections', 'settings'];
export const primaryRoutes: readonly AppRoute[] = ['gallery', 'files', 'notes', 'sharing'];

export const managementRoutes = (native: boolean): AppRoute[] => [
  'notifications',
  'trash',
  ...(native ? ['sync' as const] : []),
  'backups',
  'settings',
  ...(__DEV__ ? ['components' as const] : []),
];

export const routeHref = <Route extends AppRoute>(route: Route) => `/${route}` as const;

export function activeRoute(pathname: string) {
  if (pathname.startsWith('/shelf/')) return 'sharing';
  return routes.find((route) => pathname === routeHref(route) || pathname.startsWith(`/${route}/`));
}

export function isTvRoute(pathname: string) {
  const route = activeRoute(pathname);
  return !!route && tvRoutes.includes(route);
}
