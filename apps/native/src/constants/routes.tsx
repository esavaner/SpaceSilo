import { Icon, type LucideIcon } from '@repo/shared/native';

export const routes = {
  gallery: 'gallery',
  trash: 'trash',
  files: 'files',
  notes: 'notes',
  groups: 'groups',
  sync: 'sync',
  backups: 'backups',
  settings: 'settings',
  components: 'components',
  connections: 'connections',
} as const;

export const tvRoutes = [routes.gallery, routes.connections, routes.settings] as const;

export type AppRoute = (typeof routes)[keyof typeof routes];

export const routeHref = <Route extends AppRoute>(route: Route) => `/${route}` as const;

export const visibleRoutes = (tv: boolean, native = true): readonly AppRoute[] =>
  tv
    ? tvRoutes
    : Object.values(routes).filter(
        (route) => (route !== routes.components || __DEV__) && (route !== routes.sync || native)
      );

export const isTvRoute = (pathname: string) =>
  tvRoutes.some((route) => {
    const href = routeHref(route);
    return pathname === href || pathname.startsWith(`${href}/`);
  });

export const routeLabels: Record<keyof typeof routes, string> = {
  [routes.components]: 'navigation.components',
  [routes.gallery]: 'navigation.gallery',
  [routes.trash]: 'navigation.trash',
  [routes.files]: 'navigation.files',
  [routes.notes]: 'navigation.notes',
  [routes.groups]: 'navigation.groups',
  [routes.sync]: 'navigation.sync',
  [routes.backups]: 'navigation.backups',
  [routes.settings]: 'navigation.settings',
  [routes.connections]: 'navigation.connections',
};

export const routeIcons: Record<keyof typeof routes, LucideIcon> = {
  [routes.components]: Icon.Code,
  [routes.gallery]: Icon.Image,
  [routes.trash]: Icon.Trash,
  [routes.files]: Icon.Folder,
  [routes.notes]: Icon.FileText,
  [routes.groups]: Icon.Users,
  [routes.sync]: Icon.RefreshCw,
  [routes.backups]: Icon.DatabaseBackup,
  [routes.settings]: Icon.Settings,
  [routes.connections]: Icon.Orbit,
};
