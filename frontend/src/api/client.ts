import type {
  CatalogPageDTO,
  CatalogQueryParams,
  HealthResponse,
  ModelSelectRequest,
  ModelsResponseDTO,
  ModelSwitchResponseDTO,
  ProductDetailQueryParams,
  ProductDetailResponseDTO,
  ProductReviewsResponseDTO,
  SessionCreateRequest,
  SessionDTO,
  TurnCreateRequest,
  TurnDTO,
} from "./types";

export interface RequestOptions {
  signal?: AbortSignal;
}

interface FastApiValidationIssue {
  loc?: Array<string | number>;
  msg?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;
  readonly rawBody: string;

  constructor(message: string, status: number, detail: unknown = null, rawBody = "") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.rawBody = rawBody;
  }
}

export function resolveApiBaseUrl(rawBase?: string): string {
  const source = rawBase !== undefined ? rawBase : (import.meta.env.VITE_API_BASE_URL ?? "");
  let trimmed = source.trim();
  while (trimmed.endsWith("/")) {
    trimmed = trimmed.slice(0, -1);
  }
  if (trimmed.toLowerCase().endsWith("/api")) {
    trimmed = trimmed.slice(0, -4);
  }
  while (trimmed.endsWith("/")) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed;
}

export function buildQueryString(params?: object): string {
  if (!params) {
    return "";
  }
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (typeof value === "string") {
      if (value.trim() === "") {
        continue;
      }
      search.set(key, value);
      continue;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        continue;
      }
      search.set(key, String(value));
      continue;
    }
    if (typeof value === "boolean") {
      search.set(key, value ? "true" : "false");
    }
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : "";
}

function formatErrorMessage(status: number, statusText: string, detail: unknown, rawBody: string): string {
  if (typeof detail === "string" && detail.trim().length > 0) {
    return detail.trim();
  }
  if (Array.isArray(detail) && detail.length > 0) {
    const parts = detail
      .map((item) => {
        if (item && typeof item === "object") {
          const issue = item as FastApiValidationIssue;
          const loc = Array.isArray(issue.loc)
            ? issue.loc.slice(1).map(String).filter(Boolean).join(".")
            : "";
          const msg = typeof issue.msg === "string" ? issue.msg : "";
          if (loc && msg) {
            return `${loc}: ${msg}`;
          }
          if (msg) {
            return msg;
          }
        }
        return "";
      })
      .filter(Boolean);
    if (parts.length > 0) {
      return parts.join("; ");
    }
  }
  if (rawBody.trim().length > 0 && rawBody.trim().length < 240) {
    return rawBody.trim();
  }
  return `HTTP ${status}${statusText ? ` ${statusText}` : ""}`;
}

async function requestJson<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  options?: {
    body?: unknown;
    signal?: AbortSignal;
  },
): Promise<T> {
  const baseUrl = resolveApiBaseUrl();
  const url = `${baseUrl}${path}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  let serializedBody: string | undefined;
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
    serializedBody = JSON.stringify(options.body);
  }

  const response = await fetch(url, {
    method,
    headers,
    body: serializedBody,
    signal: options?.signal,
  });

  const rawBody = await response.text();
  let parsed: unknown = null;
  if (rawBody.trim().length > 0) {
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const detail =
      parsed && typeof parsed === "object" && "detail" in parsed
        ? (parsed as { detail: unknown }).detail
        : null;
    const message = formatErrorMessage(response.status, response.statusText, detail, rawBody);
    throw new ApiError(message, response.status, detail, rawBody);
  }

  return parsed as T;
}

export const apiClient = {
  getHealth(opts?: RequestOptions): Promise<HealthResponse> {
    return requestJson<HealthResponse>("GET", "/api/health", { signal: opts?.signal });
  },

  getModels(opts?: RequestOptions): Promise<ModelsResponseDTO> {
    return requestJson<ModelsResponseDTO>("GET", "/api/models", { signal: opts?.signal });
  },

  getCatalog(params?: CatalogQueryParams, opts?: RequestOptions): Promise<CatalogPageDTO> {
    const query = buildQueryString(params);
    return requestJson<CatalogPageDTO>("GET", `/api/catalog${query}`, { signal: opts?.signal });
  },

  getProductDetail(
    parentAsin: string,
    params?: ProductDetailQueryParams,
    opts?: RequestOptions,
  ): Promise<ProductDetailResponseDTO> {
    const query = buildQueryString(params);
    return requestJson<ProductDetailResponseDTO>(
      "GET",
      `/api/catalog/${encodeURIComponent(parentAsin)}${query}`,
      { signal: opts?.signal },
    );
  },

  getProductReviews(
    parentAsin: string,
    params?: ProductDetailQueryParams,
    opts?: RequestOptions,
  ): Promise<ProductReviewsResponseDTO> {
    const query = buildQueryString(params);
    return requestJson<ProductReviewsResponseDTO>(
      "GET",
      `/api/catalog/${encodeURIComponent(parentAsin)}/reviews${query}`,
      { signal: opts?.signal },
    );
  },

  createSession(body: SessionCreateRequest = {}, opts?: RequestOptions): Promise<SessionDTO> {
    return requestJson<SessionDTO>("POST", "/api/sessions", {
      body,
      signal: opts?.signal,
    });
  },

  getSession(sessionId: string, opts?: RequestOptions): Promise<SessionDTO> {
    return requestJson<SessionDTO>(
      "GET",
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      { signal: opts?.signal },
    );
  },

  deleteSession(sessionId: string, opts?: RequestOptions): Promise<void> {
    return requestJson<void>(
      "DELETE",
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      { signal: opts?.signal },
    );
  },

  switchSessionModel(
    sessionId: string,
    body: ModelSelectRequest,
    opts?: RequestOptions,
  ): Promise<ModelSwitchResponseDTO> {
    return requestJson<ModelSwitchResponseDTO>(
      "PATCH",
      `/api/sessions/${encodeURIComponent(sessionId)}/model`,
      {
        body,
        signal: opts?.signal,
      },
    );
  },

  postTurn(
    sessionId: string,
    body: TurnCreateRequest,
    opts?: RequestOptions,
  ): Promise<TurnDTO> {
    return requestJson<TurnDTO>(
      "POST",
      `/api/sessions/${encodeURIComponent(sessionId)}/turns`,
      {
        body,
        signal: opts?.signal,
      },
    );
  },
};
