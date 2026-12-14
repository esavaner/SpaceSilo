import { API_PREFIX_PATH, SERVER_DISABLED_MESSAGE, type ApiErrorResponse } from '@repo/shared/common';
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
export type UploadProgress = { loaded: number; total: number };
export type UploadRequestOptions = {
  signal?: AbortSignal;
  onProgress?: (progress: UploadProgress) => void;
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

export const isServerDisabledError = (error: unknown) =>
  error instanceof ApiError &&
  error.status === 503 &&
  error.responseBody?.message === SERVER_DISABLED_MESSAGE;

export const createApiErrorFromText = (status: number, statusText: string, body: string) =>
  new ApiError(status, statusText, body, parseApiErrorResponse(body));

export const createApiError = async (response: Response) =>
  createApiErrorFromText(response.status, response.statusText, await response.text());

export const parseApiResponse = <Res>(status: number, statusText: string, body: string): Res => {
  if (status < 200 || status >= 300) {
    throw createApiErrorFromText(status, statusText, body);
  }
  if (status === 204 || !body) return undefined as Res;

  try {
    return JSON.parse(body) as Res;
  } catch {
    throw new Error('Invalid API response');
  }
};

export type ApiClientOptions = {
  baseUrl: string;
  refreshToken?: string;
  saveRefreshToken: (token: string | undefined) => void | Promise<void>;
  onStatusChange?: (status: ClientStatus) => void;
  onServerDisabledChange?: (disabled: boolean) => void;
};

export class ApiClient<TAccount extends { id: string } = { id: string }> {
  public readonly baseUrl: string;
  public status: ClientStatus = ClientStatus.LOGGED_OUT;
  public enabled = true;
  public serverDisabled = false;
  public account?: TAccount;
  public loginError?: Error;

  protected accessToken?: string;
  protected refreshToken?: string;
  protected saveRefreshToken: ApiClientOptions['saveRefreshToken'];
  protected readonly apiBaseUrl: string;
  private readonly onStatusChange?: ApiClientOptions['onStatusChange'];
  private readonly onServerDisabledChange?: ApiClientOptions['onServerDisabledChange'];

  private readonly defaultConfig: RequestInit = {};
  private initializationPromise?: Promise<boolean>;

  constructor({
    baseUrl,
    saveRefreshToken,
    refreshToken,
    onStatusChange,
    onServerDisabledChange,
  }: ApiClientOptions) {
    this.status = ClientStatus.INITIALIZING;
    this.baseUrl = normalizeServerUrl(baseUrl) || baseUrl.trim();
    this.apiBaseUrl = `${this.baseUrl}${API_PREFIX_PATH}`;
    this.saveRefreshToken = saveRefreshToken;
    this.refreshToken = refreshToken;
    this.onStatusChange = onStatusChange;
    this.onServerDisabledChange = onServerDisabledChange;
  }

  protected notifyStatusChange() {
    this.onStatusChange?.(this.status);
  }

  public setServerDisabled(disabled: boolean) {
    if (this.serverDisabled === disabled) return;
    this.serverDisabled = disabled;
    this.onServerDisabledChange?.(disabled);
  }

  protected markServerDisabledError(error: unknown) {
    if (isServerDisabledError(error)) {
      this.setServerDisabled(true);
    }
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
        const error = await createApiError(response);
        this.markServerDisabledError(error);
        throw error;
      }
      if (unparsed) return response as Res;
      if (response.status === 204) return undefined as Res;
      return (await response.json()) as Res;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private rawFormDataRequest<Res>(
    path: string,
    createBody: () => FormData,
    { signal, onProgress }: UploadRequestOptions
  ) {
    return new Promise<Res>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const body = createBody();
      const abort = () => xhr.abort();
      const cleanup = () => signal?.removeEventListener('abort', abort);
      const abortError = () => {
        const error = new Error('Upload canceled');
        error.name = 'AbortError';
        return error;
      };

      xhr.open('POST', this.buildApiUrl(path));
      Object.entries(this.buildHeaders({ method: 'POST', body })).forEach(([name, value]) =>
        xhr.setRequestHeader(name, value)
      );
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
          resolve(parseApiResponse<Res>(xhr.status, xhr.statusText, xhr.responseText));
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

  private request<Res>(path: string, config: RequestInit = {}, unparsed = false) {
    return this.authenticatedRequest(() => this.rawRequest<Res>(path, config, unparsed));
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

  protected postFormDataWithProgress<Res>(
    path: string,
    createBody: () => FormData,
    options: UploadRequestOptions = {}
  ) {
    return this.authenticatedRequest(() => this.rawFormDataRequest<Res>(path, createBody, options));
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
