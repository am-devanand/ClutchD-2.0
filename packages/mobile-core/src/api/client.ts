/**
 * Typed fetch wrapper for the ClutchD mobile apps.
 *
 * Responsibilities kept deliberately small:
 * - base URL + query serialisation
 * - mobile client identification (`X-Client-Type: mobile`)
 * - bearer injection
 * - timeout and caller cancellation
 * - one refresh-and-retry on 401
 * - PII-safe error classification
 *
 * It does not cache responses. Caching is a screen concern and is documented
 * in ADR-0004.
 */

import {
  MobileApiError,
  errorFromResponse,
  asMobileError,
} from "./errors.ts";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface HttpResponseLike {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | FormData;
    signal?: AbortSignal;
  },
) => Promise<HttpResponseLike>;

export type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  query?: Record<string, QueryValue>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Defaults to true. Set false for login, register and refresh. */
  auth?: boolean;
  headers?: Record<string, string>;
  /** Prevents the automatic refresh-and-retry (used by the refresh call). */
  skipRefresh?: boolean;
}

export interface ApiClientOptions {
  baseUrl: string;
  fetchImpl?: FetchLike;
  getAccessToken?: () => string | null;
  /**
   * Resolves a fresh access token. The session controller is responsible for
   * single-flight refresh, so concurrent 401s result in one rotation.
   */
  refreshAccessToken?: () => Promise<string | null>;
  timeoutMs?: number;
  clientType?: string;
  headers?: Record<string, string>;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function defaultFetch(): FetchLike {
  const globalFetch = (globalThis as { fetch?: FetchLike }).fetch;
  if (!globalFetch) {
    throw new MobileApiError({
      kind: "configuration",
      code: "configuration",
    });
  }
  return globalFetch;
}

function buildQuery(query: Record<string, QueryValue> | undefined): string {
  if (!query) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly getAccessToken?: () => string | null;
  private readonly refreshAccessToken?: () => Promise<string | null>;
  private readonly timeoutMs: number;
  private readonly clientType: string;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: ApiClientOptions) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? defaultFetch();
    this.getAccessToken = options.getAccessToken;
    this.refreshAccessToken = options.refreshAccessToken;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.clientType = options.clientType ?? "mobile";
    this.defaultHeaders = { ...(options.headers ?? {}) };
  }

  get<T>(path: string, options: Omit<RequestOptions, "method" | "body"> = {}) {
    return this.request<T>(path, { ...options, method: "GET" });
  }

  post<T>(path: string, options: Omit<RequestOptions, "method"> = {}) {
    return this.request<T>(path, { ...options, method: "POST" });
  }

  patch<T>(path: string, options: Omit<RequestOptions, "method"> = {}) {
    return this.request<T>(path, { ...options, method: "PATCH" });
  }

  delete<T>(path: string, options: Omit<RequestOptions, "method" | "body"> = {}) {
    return this.request<T>(path, { ...options, method: "DELETE" });
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const auth = options.auth ?? true;
    const token = auth ? (this.getAccessToken?.() ?? null) : null;
    let response = await this.send(path, options, token);

    const canRetry =
      response.status === 401 &&
      auth &&
      !options.skipRefresh &&
      typeof this.refreshAccessToken === "function" &&
      !path.startsWith("/api/v1/auth/refresh");

    if (canRetry) {
      let refreshed: string | null = null;
      try {
        refreshed = await this.refreshAccessToken!();
      } catch (error) {
        throw asMobileError(error);
      }
      if (refreshed) {
        response = await this.send(path, options, refreshed);
      }
    }

    return this.consume<T>(response, options);
  }

  private buildUrl(
    path: string,
    query: Record<string, QueryValue> | undefined,
  ): string {
    if (!this.baseUrl) {
      throw new MobileApiError({
        kind: "configuration",
        code: "missing_api_url",
      });
    }
    const normalised = path.startsWith("/") ? path : `/${path}`;
    return `${this.baseUrl}${normalised}${buildQuery(query)}`;
  }

  private buildHeaders(
    options: RequestOptions,
    token: string | null,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Client-Type": this.clientType,
      ...this.defaultHeaders,
      ...(options.headers ?? {}),
    };
    const isForm =
      typeof FormData !== "undefined" && options.body instanceof FormData;
    if (options.body !== undefined && !isForm) {
      headers["Content-Type"] = "application/json";
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  private async send(
    path: string,
    options: RequestOptions,
    token: string | null,
  ): Promise<HttpResponseLike> {
    const url = this.buildUrl(path, options.query);
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const external = options.signal;
    const onExternalAbort = () => controller.abort();
    if (external) {
      if (external.aborted) {
        clearTimeout(timer);
        throw new MobileApiError({ kind: "aborted", code: "aborted" });
      }
      external.addEventListener("abort", onExternalAbort);
    }

    try {
      return await this.fetchImpl(url, {
        method: options.method ?? "GET",
        headers: this.buildHeaders(options, token),
        body:
          options.body === undefined
            ? undefined
            : typeof FormData !== "undefined" && options.body instanceof FormData
              ? options.body
              : JSON.stringify(options.body),
        signal: controller.signal,
      });
    } catch (error) {
      if (timedOut) {
        throw new MobileApiError({ kind: "timeout", code: "timeout", cause: error });
      }
      if (external?.aborted) {
        throw new MobileApiError({ kind: "aborted", code: "aborted", cause: error });
      }
      throw new MobileApiError({ kind: "network", code: "network", cause: error });
    } finally {
      clearTimeout(timer);
      external?.removeEventListener("abort", onExternalAbort);
    }
  }

  private async readBody(response: HttpResponseLike): Promise<unknown> {
    const text = await response.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private async consume<T>(
    response: HttpResponseLike,
    options: RequestOptions,
  ): Promise<T> {
    if (options.method === "DELETE" && response.status === 204) {
      return undefined as T;
    }
    const body = await this.readBody(response);

    if (!response.ok) {
      throw errorFromResponse(response, body);
    }

    if (body === undefined || body === null) {
      return undefined as T;
    }
    if (typeof body === "string") {
      throw new MobileApiError({ kind: "malformed", code: "malformed" });
    }
    return body as T;
  }
}
