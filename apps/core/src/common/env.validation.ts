import { isIP } from 'node:net';

const REQUIRED_ENV_VARS = ['DATABASE_URL', 'FILES_PATH', 'STORAGE_PATH', 'APPDATA_PATH', 'JWT_SECRET'] as const;
const JWT_SECRET_MIN_LENGTH = 32;

type Environment = Readonly<{
  databaseUrl: string;
  jwtSecret: string;
  filesPath: string;
  storagePath: string;
  appDataPath: string;
  backupUploadKiBps: number;
  drivePath?: string;
  webDistPath?: string;
  trustedProxyIp?: string;
  corsOrigins: readonly string[];
}>;

export let environment: Environment;

export function validateEnvironment(env: Record<string, unknown>) {
  const missing = REQUIRED_ENV_VARS.filter((key) => {
    const value = env[key];
    return typeof value !== 'string' || value.trim().length === 0;
  });

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  const jwtSecret = (env.JWT_SECRET as string).trim();
  if (jwtSecret.length < JWT_SECRET_MIN_LENGTH) {
    throw new Error(`JWT_SECRET must be at least ${JWT_SECRET_MIN_LENGTH} characters long`);
  }

  const trustedProxyIp = String(env.TRUSTED_PROXY_IP ?? '').trim();
  if (trustedProxyIp && !isIP(trustedProxyIp)) {
    throw new Error('TRUSTED_PROXY_IP must be a single proxy IP address');
  }
  const backupUploadKiBps = Number(env.BACKUP_UPLOAD_KIB_PER_SECOND || 0);
  if (!Number.isSafeInteger(backupUploadKiBps) || backupUploadKiBps < 0)
    throw new Error('BACKUP_UPLOAD_KIB_PER_SECOND must be a non-negative integer');
  const origins = String(env.CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  for (const origin of origins) {
    const url = URL.parse(origin);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.origin !== origin || origin.includes('*')) {
      throw new Error('CORS_ORIGINS must contain only explicit HTTP or HTTPS origins without a trailing slash');
    }
  }
  environment = Object.freeze({
    databaseUrl: env.DATABASE_URL as string,
    backupUploadKiBps,
    jwtSecret,
    filesPath: env.FILES_PATH as string,
    storagePath: env.STORAGE_PATH as string,
    appDataPath: env.APPDATA_PATH as string,
    drivePath: typeof env.DRIVE_PATH === 'string' ? env.DRIVE_PATH.trim() || undefined : undefined,
    webDistPath:
      typeof env.WEB_DIST_PATH === 'string' && env.WEB_DIST_PATH.trim() ? env.WEB_DIST_PATH.trim() : undefined,
    trustedProxyIp: trustedProxyIp || undefined,
    corsOrigins: Object.freeze(origins),
  });
}
