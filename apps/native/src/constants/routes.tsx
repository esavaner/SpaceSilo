import { Icon, type LucideIcon } from '@repo/shared/native';

export const routes = {
  index: 'index',
  gallery: 'gallery',
  trash: 'trash',
  files: 'files',
  notes: 'notes',
  groups: 'groups',
  backups: 'backups',
  settings: 'settings',
  connections: 'connections',
} as const;

export const tvRoutes = [routes.gallery, routes.connections, routes.settings] as const;

export type AppRoute = (typeof routes)[keyof typeof routes];

export const routeHref = (route: AppRoute) => (route === routes.index ? '/' : (`/${route}` as const));

export const visibleRoutes = (tv: boolean): readonly AppRoute[] => (tv ? tvRoutes : Object.values(routes));

export const isTvRoute = (pathname: string) =>
  tvRoutes.some((route) => {
    const href = routeHref(route);
    return pathname === href || pathname.startsWith(`${href}/`);
  });

export const routeLabels: Record<keyof typeof routes, string> = {
  [routes.index]: 'navigation.dashboard',
  [routes.gallery]: 'navigation.gallery',
  [routes.trash]: 'navigation.trash',
  [routes.files]: 'navigation.files',
  [routes.notes]: 'navigation.notes',
  [routes.groups]: 'navigation.groups',
  [routes.backups]: 'navigation.backups',
  [routes.settings]: 'navigation.settings',
  [routes.connections]: 'navigation.connections',
};

export const routeIcons: Record<keyof typeof routes, LucideIcon> = {
  [routes.index]: Icon.LayoutDashboard,
  [routes.gallery]: Icon.Image,
  [routes.trash]: Icon.Trash,
  [routes.files]: Icon.Folder,
  [routes.notes]: Icon.FileText,
  [routes.groups]: Icon.Users,
  [routes.backups]: Icon.DatabaseBackup,
  [routes.settings]: Icon.Settings,
  [routes.connections]: Icon.Orbit,
};
