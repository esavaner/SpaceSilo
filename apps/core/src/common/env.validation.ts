const REQUIRED_ENV_VARS = ['DATABASE_URL', 'FILES_PATH', 'STORAGE_PATH', 'APPDATA_PATH', 'JWT_SECRET'] as const;
export const JWT_SECRET_MIN_LENGTH = 32;

export type Environment = Readonly<{
  databaseUrl: string;
  jwtSecret: string;
  filesPath: string;
  storagePath: string;
  appDataPath: string;
  webDistPath?: string;
  corsOrigins: readonly string[];
}>;

export let environment: Environment;

export function parseCorsOrigins(value: unknown): string[] {
  if (typeof value !== 'string') {
    return [];
  }

  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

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

  environment = Object.freeze({
    databaseUrl: env.DATABASE_URL as string,
    jwtSecret,
    filesPath: env.FILES_PATH as string,
    storagePath: env.STORAGE_PATH as string,
    appDataPath: env.APPDATA_PATH as string,
    webDistPath:
      typeof env.WEB_DIST_PATH === 'string' && env.WEB_DIST_PATH.trim() ? env.WEB_DIST_PATH.trim() : undefined,
    corsOrigins: Object.freeze(parseCorsOrigins(env.CORS_ORIGINS)),
  });
}
