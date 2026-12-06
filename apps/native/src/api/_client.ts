import { API_PREFIX_PATH } from '@repo/shared/common';
import { type ApiErrorResponse } from '@repo/shared/common';
import { normalizeServerUrl } from '../lib/server-url';

export const ServerType = { CORE: 'core', DROPBOX: 'dropbox', GOOGLE_DRIVE: 'googleDrive' } as const;

const GET_TIMEOUT_MS = 15_000;

export const ClientStatus = {
  LOGGED_OUT: 'logged_out',
  INITIALIZING: 'initializing',
  LOGGED_IN: 'logged_in',
  ERROR: 'error',
} as const;

export type ServerType = (typeof ServerType)[keyof typeof ServerType];
export type ClientStatus = (typeof ClientStatus)[keyof typeof ClientStatus];

export const ConnectionStatus = {
  ONLINE: 'online',
  OFFLINE: 'offline',
  SIGNED_OUT: 'signedOut',
} as const;

export type ConnectionStatus = (typeof ConnectionStatus)[keyof typeof ConnectionStatus];

export const getConnectionStatus = (status: ClientStatus): ConnectionStatus => {
  if (status === ClientStatus.LOGGED_IN) return ConnectionStatus.ONLINE;
  if (status === ClientStatus.LOGGED_OUT) return ConnectionStatus.SIGNED_OUT;
  return ConnectionStatus.OFFLINE;
};

const parseApiErrorResponse = (body: string): ApiErrorResponse | undefined => {
  if (!body) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(body) as Partial<ApiErrorResponse>;

    if (typeof parsed.message !== 'string' || typeof parsed.statusCode !== 'number') {
      return undefined;
    }

    return parsed as ApiErrorResponse;
  } catch {
    return undefined;
  }
};

export class ApiError extends Error {
  public readonly status: number;
  public readonly statusText: string;
  public readonly responseBody?: ApiErrorResponse;

  constructor(status: number, statusText: string, body: string, responseBody?: ApiErrorResponse) {
    super(responseBody?.message ?? `API call failed: ${status} ${statusText} - ${body}`);
    this.status = status;
    this.statusText = statusText;
    this.message = responseBody?.message || '';
    this.responseBody = responseBody;
  }
}

export const createApiError = async (response: Response) => {
  const errorText = await response.text();
  return new ApiError(response.status, response.statusText, errorText, parseApiErrorResponse(errorText));
};

export type ApiClientOptions = {
  baseUrl: string;
  refreshToken?: string;
  saveRefreshToken: (token: string | undefined) => void | Promise<void>;
  onStatusChange?: (status: ClientStatus) => void;
};

export class ApiClient<TAccount = unknown> {
  public readonly baseUrl: string;
  public status: ClientStatus = ClientStatus.LOGGED_OUT;
  public enabled = true;
  public account?: TAccount;
  public loginError?: Error;

  protected accessToken?: string;
  protected refreshToken?: string;
  protected saveRefreshToken: ApiClientOptions['saveRefreshToken'];
  protected readonly apiBaseUrl: string;
  private readonly onStatusChange?: ApiClientOptions['onStatusChange'];

  private readonly defaultConfig: RequestInit = {};
  private initializationPromise?: Promise<boolean>;

  constructor({ baseUrl, saveRefreshToken, refreshToken, onStatusChange }: ApiClientOptions) {
    this.status = ClientStatus.INITIALIZING;
    this.baseUrl = normalizeServerUrl(baseUrl) || baseUrl.trim();
    this.apiBaseUrl = `${this.baseUrl}${API_PREFIX_PATH}`;
    this.saveRefreshToken = saveRefreshToken;
    this.refreshToken = refreshToken;
    this.onStatusChange = onStatusChange;
  }

  protected notifyStatusChange() {
    this.onStatusChange?.(this.status);
  }

  protected buildApiUrl(path: string) {
    return `${this.apiBaseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  protected startLogin(login: () => Promise<void | boolean>) {
    this.status = ClientStatus.INITIALIZING;
    this.loginError = undefined;
    this.initializationPromise = (async () => {
      try {
        const loginResult = await login();
        if (loginResult === false) {
          this.status = ClientStatus.ERROR;
          this.loginError = new Error('Login failed');
          this.notifyStatusChange();
          return false;
        }
        this.status = ClientStatus.LOGGED_IN;
        this.notifyStatusChange();
        return true;
      } catch (error) {
        this.status = ClientStatus.ERROR;
        this.loginError = error instanceof Error ? error : new Error('Login failed');
        this.notifyStatusChange();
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
    this.status = ClientStatus.LOGGED_OUT;
    this.accessToken = undefined;
    this.refreshToken = undefined;
    this.account = undefined;
    this.notifyStatusChange();
    await this.saveRefreshToken(undefined);
  }

  public getAuthHeaders(): Record<string, string> {
    if (!this.accessToken) {
      return {};
    }

    return { Authorization: `Bearer ${this.accessToken}` };
  }

  private headersToRecord(headers?: HeadersInit) {
    if (!headers) return {};
    if (headers instanceof Headers) {
      const out: Record<string, string> = {};
      headers.forEach((value, key) => {
        out[key] = value;
      });
      return out;
    }
    return Array.isArray(headers) ? Object.fromEntries(headers) : headers;
  }

  private buildHeaders(config: RequestInit) {
    const headers: Record<string, string> = {
      ...this.headersToRecord(this.defaultConfig.headers),
      ...this.headersToRecord(config.headers),
      ...this.getAuthHeaders(),
    };

    if (
      !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type') &&
      config.body !== undefined &&
      !(config.body instanceof FormData)
    ) {
      headers['Content-Type'] = 'application/json';
    }

    return headers;
  }

  protected async rawRequest<Res>(path: string, config: RequestInit = {}, unparsed = false) {
    // Hung JSON reads should fail (and surface as a per-server error) instead of loading forever.
    const timeout =
      config.method === 'GET' && !unparsed && !config.signal && typeof AbortController !== 'undefined'
        ? new AbortController()
        : undefined;
    const timer = timeout ? setTimeout(() => timeout.abort(), GET_TIMEOUT_MS) : undefined;
    const doFetch = () =>
      fetch(this.buildApiUrl(path), {
        ...this.defaultConfig,
        ...config,
        ...(timeout ? { signal: timeout.signal } : {}),
        headers: this.buildHeaders(config),
      });
    try {
      const response = await doFetch();
      if (!response.ok) {
        throw await createApiError(response);
      }
      if (unparsed) return response as Res;
      if (response.status === 204) return undefined as Res;
      return (await response.json()) as Res;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async request<Res>(path: string, config: RequestInit = {}, unparsed = false) {
    if (this.initializationPromise) await this.initializationPromise;
    const requestToken = this.accessToken;
    try {
      return await this.rawRequest<Res>(path, config, unparsed);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) {
        throw error;
      }
      if (this.accessToken && this.accessToken !== requestToken) {
        return this.rawRequest<Res>(path, config, unparsed);
      }
      const refreshed = await this.reconnect();
      if (!refreshed) {
        if (this.status !== ClientStatus.LOGGED_OUT && !this.refreshToken) await this.logout();
        throw this.loginError ?? error;
      }
      return this.rawRequest<Res>(path, config, unparsed);
    }
  }

  public get<Res>(path: string, config?: RequestInit) {
    return this.request<Res>(path, { ...config, method: 'GET' });
  }

  public async getBlob(path: string, config?: RequestInit) {
    const response = await this.request<Response>(path, { ...config, method: 'GET' }, true);
    return response.blob();
  }

  public async getText(path: string, config?: RequestInit) {
    const response = await this.request<Response>(path, { ...config, method: 'GET' }, true);
    return response.text();
  }

  private bodyRequest<Req, Res>(method: string, path: string, body?: Req, config?: RequestInit) {
    return this.request<Res>(path, {
      ...config,
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  public post<Req, Res>(path: string, body?: Req, config?: RequestInit) {
    return this.bodyRequest<Req, Res>('POST', path, body, config);
  }

  public postFormData<Res>(path: string, body: FormData, config?: RequestInit) {
    return this.request<Res>(path, {
      ...config,
      method: 'POST',
      body,
    });
  }

  public put<Req, Res>(path: string, body?: Req, config?: RequestInit) {
    return this.bodyRequest<Req, Res>('PUT', path, body, config);
  }

  public patch<Req, Res>(path: string, body?: Req, config?: RequestInit) {
    return this.bodyRequest<Req, Res>('PATCH', path, body, config);
  }

  public delete<Req, Res>(path: string, body?: Req, config?: RequestInit) {
    return this.bodyRequest<Req, Res>('DELETE', path, body, config);
  }

  public async reconnect() {
    return false;
  }
}
