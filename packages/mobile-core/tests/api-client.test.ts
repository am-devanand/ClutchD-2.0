import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { ApiClient } from "../src/api/client.ts";
import { MobileApiError } from "../src/api/errors.ts";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string | FormData;
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const lower = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => lower.get(name.toLowerCase()) ?? null },
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  };
}

function makeClient(
  handler: (call: Call) => Promise<ReturnType<typeof jsonResponse>>,
  overrides: Partial<ConstructorParameters<typeof ApiClient>[0]> = {},
) {
  const calls: Call[] = [];
  const client = new ApiClient({
    baseUrl: "https://api.clutchd.test/",
    fetchImpl: async (url, init) => {
      const call: Call = {
        url,
        method: init.method ?? "GET",
        headers: init.headers ?? {},
        body: init.body,
      };
      calls.push(call);
      return handler(call);
    },
    ...overrides,
  });
  return { client, calls };
}

describe("ApiClient", () => {
  it("identifies as mobile and injects the bearer token", async () => {
    const { client, calls } = makeClient(async () => jsonResponse(200, { id: "u1" }), {
      getAccessToken: () => "access-1",
    });

    const result = await client.get<{ id: string }>("/api/v1/me", {
      query: { limit: 10, skipped: undefined, flag: true },
    });

    assert.deepEqual(result, { id: "u1" });
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0]!.url,
      "https://api.clutchd.test/api/v1/me?limit=10&flag=true",
    );
    assert.equal(calls[0]!.headers.Authorization, "Bearer access-1");
    assert.equal(calls[0]!.headers["X-Client-Type"], "mobile");
    assert.equal(calls[0]!.headers["Content-Type"], undefined);
  });

  it("does not attach a token to unauthenticated auth calls", async () => {
    const { client, calls } = makeClient(
      async () => jsonResponse(200, { access_token: "a", user: {} }),
      { getAccessToken: () => "access-1" },
    );

    await client.post("/api/v1/auth/login", {
      auth: false,
      body: { email: "a@b.test", password: "secret" },
    });

    assert.equal(calls[0]!.headers.Authorization, undefined);
    assert.equal(calls[0]!.headers["Content-Type"], "application/json");
    assert.equal(typeof calls[0]!.body, "string");
    assert.deepEqual(JSON.parse(calls[0]!.body as string), {
      email: "a@b.test",
      password: "secret",
    });
  });

  it("throws a PII-safe error for a non-2xx response", async () => {
    const { client } = makeClient(async () =>
      jsonResponse(
        401,
        {
          error: {
            code: "invalid_credentials",
            message: "a@b.test hunter2",
          },
          request_id: "req-9",
        },
        { "retry-after": "12" },
      ),
    );

    await assert.rejects(
      client.post("/api/v1/auth/login", { auth: false, body: {} }),
      (error: unknown) => {
        assert.ok(error instanceof MobileApiError);
        assert.equal(error.code, "invalid_credentials");
        assert.equal(error.requestId, "req-9");
        assert.ok(!error.message.includes("a@b.test"));
        return true;
      },
    );
  });

  it("refreshes once and retries a 401 exactly once", async () => {
    let token: string | null = "old";
    let refreshes = 0;
    const { client, calls } = makeClient(
      async (call) => {
        if (call.headers.Authorization === "Bearer new") {
          return jsonResponse(200, { id: "u1" });
        }
        return jsonResponse(401, { error: { code: "unauthorized" } });
      },
      {
        getAccessToken: () => token,
        refreshAccessToken: async () => {
          refreshes += 1;
          token = "new";
          return "new";
        },
      },
    );

    const result = await client.get<{ id: string }>("/api/v1/me");

    assert.deepEqual(result, { id: "u1" });
    assert.equal(refreshes, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.headers.Authorization, "Bearer new");
  });

  it("surfaces the original 401 when refresh cannot recover the session", async () => {
    const { client, calls } = makeClient(
      async () => jsonResponse(401, { error: { code: "unauthorized" } }),
      {
        getAccessToken: () => "old",
        refreshAccessToken: async () => null,
      },
    );

    await assert.rejects(client.get("/api/v1/me"), (error: unknown) => {
      assert.ok(error instanceof MobileApiError);
      assert.equal(error.status, 401);
      return true;
    });
    assert.equal(calls.length, 1);
  });

  it("never tries to refresh the refresh endpoint itself", async () => {
    let refreshes = 0;
    const { client, calls } = makeClient(
      async () => jsonResponse(401, { error: { code: "invalid_refresh" } }),
      {
        refreshAccessToken: async () => {
          refreshes += 1;
          return "new";
        },
      },
    );

    await assert.rejects(
      client.post("/api/v1/auth/refresh", {
        auth: false,
        body: { refresh_token: "r" },
      }),
    );
    assert.equal(refreshes, 0);
    assert.equal(calls.length, 1);
  });

  it("maps a timeout to a retryable timeout error", async () => {
    const client = new ApiClient({
      baseUrl: "https://api.clutchd.test",
      timeoutMs: 5,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    });

    await assert.rejects(client.get("/api/v1/me"), (error: unknown) => {
      assert.ok(error instanceof MobileApiError);
      assert.equal(error.kind, "timeout");
      assert.equal(error.code, "timeout");
      return true;
    });
  });

  it("honours caller cancellation", async () => {
    const controller = new AbortController();
    const client = new ApiClient({
      baseUrl: "https://api.clutchd.test",
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    });

    const pending = client.get("/api/v1/me", { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, (error: unknown) => {
      assert.ok(error instanceof MobileApiError);
      assert.equal(error.kind, "aborted");
      return true;
    });
  });

  it("returns undefined for 204 responses", async () => {
    const { client } = makeClient(async () => jsonResponse(204, undefined));
    const result = await client.delete("/api/v1/me/device-tokens/x");
    assert.equal(result, undefined);
  });

  it("rejects a successful response that is not JSON", async () => {
    const client = new ApiClient({
      baseUrl: "https://api.clutchd.test",
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        headers: { get: () => "text/html" },
        text: async () => "<html>hello</html>",
      }),
    });

    await assert.rejects(client.get("/api/v1/me"), (error: unknown) => {
      assert.ok(error instanceof MobileApiError);
      assert.equal(error.kind, "malformed");
      return true;
    });
  });

  it("fails clearly when the API base URL is missing", async () => {
    const client = new ApiClient({ baseUrl: "", fetchImpl: async () => jsonResponse(200, {}) });
    await assert.rejects(client.get("/api/v1/me"), (error: unknown) => {
      assert.ok(error instanceof MobileApiError);
      assert.equal(error.code, "missing_api_url");
      return true;
    });
  });

  it("sends FormData without JSON Content-Type and keeps auth/idempotency headers", async () => {
    const { client, calls } = makeClient(
      async () => jsonResponse(201, { id: "k1" }),
      { getAccessToken: () => "access-token" },
    );
    const form = new FormData();
    form.append("document_type", "aadhaar");

    await client.post("/api/v1/providers/p1/kyc/upload", {
      body: form,
      headers: { "Idempotency-Key": "kyc-key-1" },
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.body, form);
    const headers = calls[0]!.headers;
    assert.equal("Content-Type" in headers, false);
    assert.equal(headers.Authorization, "Bearer access-token");
    assert.equal(headers["Idempotency-Key"], "kyc-key-1");
  });
});
