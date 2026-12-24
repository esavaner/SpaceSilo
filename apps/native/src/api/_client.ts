import {
  API_PREFIX_PATH,
  DEFAULT_MIME_TYPE,
  normalizeServerUrl,
  readApiMessage,
  SERVER_DISABLED_MESSAGE,
  type ApiMessage,
  type UserResponse,
} from '@repo/shared/common';

const JSON_TIMEOUT_MS = 15_000;

type QueryValue = string | number | boolean | null | undefined;

export function buildQuery<K extends string>(path: string, query?: Partial<Record<K, QueryValue | QueryValue[]>>) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item != null) params.append(key, String(item));
    }
  }
  const suffix = params.toString();
  return suffix ? path + (path.includes('?') ? '&' : '?') + suffix : path;
}

export const ClientStatus = {
  LOGGED_OUT: 'logged_out',
  INITIALIZING: 'initializing',
  LOGGED_IN: 'logged_in',
  ERROR: 'error',
} as const;

export type ClientStatus = (typeof ClientStatus)[keyof typeof ClientStatus];
export type UploadRequestOptions = {
  signal?: AbortSignal;
  onProgress?: (progress: { loaded: number; total: number }) => void;
};

export const ConnectionStatus = {
  ONLINE: 'online',
  OFFLINE: 'offline',
  SIGNED_OUT: 'signedOut',
  DISABLED: 'disabled',
} as const;

export type ConnectionStatus = (typeof ConnectionStatus)[keyof typeof ConnectionStatus];

export const getConnectionStatus = (status: ClientStatus, serverDisabled = false): ConnectionStatus => {
  if (serverDisabled) return ConnectionStatus.DISABLED;
  if (status === ClientStatus.LOGGED_IN) return ConnectionStatus.ONLINE;
  if (status === ClientStatus.LOGGED_OUT) return ConnectionStatus.SIGNED_OUT;
  return ConnectionStatus.OFFLINE;
};

function parseApiErrorResponse(body: string): ApiMessage | undefined {
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.statusCode === 'number') return readApiMessage(parsed);
  } catch {
    // A proxy can return plain text or HTML.
  }
}

export class ApiError extends Error {
  readonly responseBody?: ApiMessage;

  constructor(
    readonly status: number,
    body: string
  ) {
    const response = parseApiErrorResponse(body);
    super(response?.message ?? '');
    this.responseBody = response;
  }
}

export const isServerDisabledError = (error: unknown) =>
  error instanceof ApiError && error.status === 503 && error.responseBody?.message === SERVER_DISABLED_MESSAGE;

export const createApiError = async (response: Response) => new ApiError(response.status, await response.text());

export const parseApiResponse = <Res>(status: number, body: string): Res => {
  if (status < 200 || status >= 300) {
    throw new ApiError(status, body);
  }
  if (status === 204 || !body) return undefined as Res;

  try {
    return JSON.parse(body) as Res;
  } catch {
    throw new Error('Invalid API response');
  }
};

type ClientCallbacks = {
  loadRefreshToken?: () => Promise<string | undefined>;
  getRefreshLockKey?: () => string | undefined;
  onServerNameChange?: (serverName: string) => void | Promise<void>;
  saveRefreshToken: (token: string | undefined) => void | Promise<void>;
  onStatusChange?: (status: ClientStatus) => void;
  onServerDisabledChange?: (disabled: boolean) => void;
};

export type ApiClientOptions = ClientCallbacks & {
  baseUrl: string;
  refreshToken?: string;
};

export abstract class ApiClient {
  public readonly baseUrl: string;
  public status: ClientStatus = ClientStatus.INITIALIZING;
  public serverDisabled = false;
  public account?: UserResponse;
  public loginError?: Error;

  protected accessToken?: string;
  protected refreshToken?: string;
  protected readonly callbacks: ClientCallbacks;

  private initializationPromise?: Promise<boolean>;

  constructor({ baseUrl, refreshToken, ...callbacks }: ApiClientOptions) {
    this.baseUrl = normalizeServerUrl(baseUrl);
    this.refreshToken = refreshToken;
    this.callbacks = callbacks;
  }

  protected setStatus(status: ClientStatus) {
    this.status = status;
    this.callbacks.onStatusChange?.(status);
  }

  public setServerDisabled(disabled: boolean) {
    if (this.serverDisabled === disabled) return;
    this.serverDisabled = disabled;
    this.callbacks.onServerDisabledChange?.(disabled);
  }

  private markServerDisabledError(error: unknown) {
    if (isServerDisabledError(error)) this.setServerDisabled(true);
  }

  protected buildApiUrl(path: string) {
    return `${this.baseUrl}${API_PREFIX_PATH}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  protected startLogin(login: () => Promise<void>) {
    this.status = ClientStatus.INITIALIZING;
    this.loginError = undefined;
    this.initializationPromise = (async () => {
      try {
        await login();
        this.setStatus(ClientStatus.LOGGED_IN);
        return true;
      } catch (error) {
        this.loginError = error instanceof Error ? error : new Error('Login failed');
        this.setStatus(ClientStatus.ERROR);
        return false;
      }
    })();
    return this.initializationPromise;
  }

  public async waitForLogin() {
    if (!(await this.initializationPromise)) {
      throw this.loginError ?? new Error('Login failed');
    }
  }

  public async logout() {
    this.accessToken = undefined;
    this.refreshToken = undefined;
    this.account = undefined;
    this.setStatus(ClientStatus.LOGGED_OUT);
    await this.callbacks.saveRefreshToken(undefined);
  }

  public getAuthHeaders(): Record<string, string> {
    return this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {};
  }

  protected async rawRequest<Res>(
    path: string,
    config: Pick<RequestInit, 'method' | 'signal'> & { body?: string | Blob },
    mode: 'json' | 'raw' | 'auth' = 'json',
    request = fetch
  ) {
    // A stalled session refresh also blocks the initial restore of other servers.
    const timed = mode === 'auth' || (mode === 'json' && config.method === 'GET');
    const timeout = timed && typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const abort = () => timeout?.abort();
    const timer = timeout ? setTimeout(abort, JSON_TIMEOUT_MS) : undefined;
    if (timeout) {
      if (config.signal?.aborted) abort();
      else config.signal?.addEventListener('abort', abort);
    }
    try {
      const response = await request(this.buildApiUrl(path), {
        ...config,
        ...(timeout ? { signal: timeout.signal } : {}),
        headers: {
          ...(mode === 'auth' ? {} : this.getAuthHeaders()),
          ...(config.body === undefined
            ? {}
            : { 'Content-Type': typeof config.body === 'string' ? 'application/json' : DEFAULT_MIME_TYPE }),
        },
      });
      if (!response.ok) {
        const error = await createApiError(response);
        this.markServerDisabledError(error);
        throw error;
      }
      if (mode === 'raw') return response as Res;
      if (response.status === 204) return undefined as Res;
      return (await response.json()) as Res;
    } finally {
      if (timer) clearTimeout(timer);
      if (timeout) config.signal?.removeEventListener('abort', abort);
    }
  }

  protected rawFormDataRequest<Res>(path: string, body: FormData, { signal, onProgress }: UploadRequestOptions) {
    return new Promise<Res>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const abort = () => xhr.abort();
      const cleanup = () => signal?.removeEventListener('abort', abort);
      const abortError = () => {
        const error = new Error('Upload canceled');
        error.name = 'AbortError';
        return error;
      };

      xhr.open('POST', this.buildApiUrl(path));
      Object.entries(this.getAuthHeaders()).forEach(([name, value]) => xhr.setRequestHeader(name, value));
      xhr.upload.onprogress = (event) => {
        onProgress?.({ loaded: event.loaded, total: event.lengthComputable ? event.total : 0 });
      };
      xhr.onerror = () => {
        cleanup();
        reject(new Error('Upload failed'));
      };
      xhr.onabort = () => {
        cleanup();
        reject(abortError());
      };
      xhr.onload = () => {
        cleanup();
        try {
          resolve(parseApiResponse<Res>(xhr.status, xhr.responseText));
        } catch (error) {
          reject(error);
        }
      };

      if (signal?.aborted) {
        cleanup();
        reject(abortError());
        return;
      }
      signal?.addEventListener('abort', abort, { once: true });
      xhr.send(body);
    });
  }

  protected async authenticatedRequest<Res>(requestAction: () => Promise<Res>) {
    if (this.initializationPromise) await this.initializationPromise;
    const requestToken = this.accessToken;
    const accountId = this.account?.id;
    const retry = (error: ApiError) => {
      // A token refresh may have loaded a different account while an upload was pending.
      if (accountId && this.account?.id !== accountId) throw error;
      return requestAction();
    };
    try {
      return await requestAction();
    } catch (error) {
      this.markServerDisabledError(error);
      if (!(error instanceof ApiError) || error.status !== 401) {
        throw error;
      }
      if (this.accessToken && this.accessToken !== requestToken) {
        return retry(error);
      }
      const refreshed = await this.reconnect();
      if (!refreshed) {
        if (this.status !== ClientStatus.LOGGED_OUT && !this.refreshToken) await this.logout();
        throw this.loginError ?? error;
      }
      return retry(error);
    }
  }

  protected get<Res>(path: string, signal?: AbortSignal) {
    return this.authenticatedRequest(() => this.rawRequest<Res>(path, { method: 'GET', signal }));
  }

  protected async getText(path: string) {
    const response = await this.authenticatedRequest(() => this.rawRequest<Response>(path, { method: 'GET' }, 'raw'));
    return response.text();
  }

  protected send<Res>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal) {
    return this.authenticatedRequest(() => this.rawRequest<Res>(path, { method, body: JSON.stringify(body), signal }));
  }

  public abstract reconnect(): Promise<boolean>;
}
