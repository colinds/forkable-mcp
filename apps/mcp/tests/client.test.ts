import { describe, expect, test } from "bun:test";
import { ForkableClient } from "@/server/net/client.ts";
import { MutationError, MutationOutcomeUnknownError } from "@/server/net/errors.ts";
import { type FetchImpl } from "@/server/net/endpoints.ts";
import { type SessionRecord } from "@/server/auth/session.ts";

function response(
  status: number,
  body: unknown,
  setCookies: string[] = [],
  redirected = false,
): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    redirected,
    headers: { getSetCookie: () => setCookies },
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  } as unknown as Response;
}

function session(): SessionRecord {
  return {
    version: 1,
    cookie: "_easyorder_session=live; sticky=one",
    csrf: "csrf-old",
    updatedAt: "2026-08-24T00:00:00.000Z",
    delegationSessionId: null,
  };
}

function client(fetchImpl: FetchImpl): ForkableClient {
  return new ForkableClient({
    session: session(),
    fetchImpl,
    onSessionChange: async () => {},
  });
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("expected rejection");
}

describe("mutation transport", () => {
  test("does not replay an ambiguous transport failure", async () => {
    let calls = 0;
    const c = client(async () => {
      calls++;
      throw new TypeError("connection closed after upload");
    });

    expect(await rejection(c.mutate("addPiece", "errors", { itemId: 1 }))).toBeInstanceOf(
      MutationOutcomeUnknownError,
    );
    expect(calls).toBe(1);
  });

  test.each([302, 408, 503])("does not replay ambiguous HTTP %d", async (status) => {
    let calls = 0;
    let redirect: RequestRedirect | undefined;
    const c = client(async (_url, init) => {
      calls++;
      redirect = init?.redirect;
      return response(status, { error: "upstream" });
    });

    const error = await rejection(c.mutate("addPiece", "errors", { itemId: 1 }));
    expect(error).toBeInstanceOf(MutationOutcomeUnknownError);
    expect((error as MutationOutcomeUnknownError).status).toBe(status);
    expect(calls).toBe(1);
    expect(redirect).toBe("manual");
  });

  test("a stalled CSRF request times out before a mutation can be sent", async () => {
    const requested: string[] = [];
    const c = new ForkableClient({
      session: { ...session(), csrf: undefined },
      timeoutMs: 10,
      fetchImpl: async (url, init) => {
        requested.push(url);
        const signal = init?.signal;
        if (!signal) throw new Error("Missing deadline");
        signal.throwIfAborted();
        return new Promise<Response>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
      },
    });
    await expect(c.mutate("removePiece", "errors", {})).rejects.toMatchObject({
      name: "TimeoutError",
    });
    expect(requested.map((url) => new URL(url).pathname)).toEqual(["/api/v2/csrf_token"]);
  });

  test("an empty payload is ambiguous even when the operation key exists", async () => {
    let calls = 0;
    const c = client(async () => {
      calls++;
      return response(200, { data: { removePiece: {} } });
    });
    await expect(c.mutate("removePiece", "errors", {})).rejects.toBeInstanceOf(
      MutationOutcomeUnknownError,
    );
    expect(calls).toBe(1);
  });

  test("explicit nullable errors are distinct from missing errors", async () => {
    const c = client(async () => response(200, { data: { removePiece: { errors: null } } }));
    await expect(c.mutate("removePiece", "errors", {})).resolves.toEqual({ errors: null });
  });

  test("does not replay malformed JSON or a missing payload", async () => {
    let malformedCalls = 0;
    const malformed = client(async () => {
      malformedCalls++;
      return response(200, new SyntaxError("bad json"));
    });
    expect(await rejection(malformed.mutate("addPiece", "errors", { itemId: 1 }))).toBeInstanceOf(
      MutationOutcomeUnknownError,
    );
    expect(malformedCalls).toBe(1);

    let missingCalls = 0;
    const missing = client(async () => {
      missingCalls++;
      return response(200, { data: {} });
    });
    expect(await rejection(missing.mutate("addPiece", "errors", { itemId: 1 }))).toBeInstanceOf(
      MutationOutcomeUnknownError,
    );
    expect(missingCalls).toBe(1);
  });

  test("rejects pre-execution GraphQL request errors without replaying", async () => {
    let calls = 0;
    const c = client(async () => {
      calls++;
      return response(200, { errors: [{ message: "resolver failed" }] });
    });

    expect(await rejection(c.mutate("addPiece", "errors", { itemId: 1 }))).toBeInstanceOf(
      MutationError,
    );
    expect(calls).toBe(1);
  });

  test("treats GraphQL field errors accompanying data as outcome unknown", async () => {
    const c = client(async () =>
      response(200, {
        data: { addPiece: null },
        errors: [{ message: "resolver failed" }],
      }),
    );

    expect(await rejection(c.mutate("addPiece", "errors", { itemId: 1 }))).toBeInstanceOf(
      MutationOutcomeUnknownError,
    );
  });

  test("treats a followed redirect as outcome unknown", async () => {
    const c = client(async () => response(200, { data: {} }, [], true));

    expect(await rejection(c.mutate("addPiece", "errors", { itemId: 1 }))).toBeInstanceOf(
      MutationOutcomeUnknownError,
    );
  });

  test("treats generic 422 as a rejection without minting CSRF", async () => {
    const urls: string[] = [];
    const c = client(async (url) => {
      urls.push(url);
      return response(422, { errors: [{ message: "invalid attributes" }] });
    });

    const error = await rejection(c.mutate("addPiece", "errors", { itemId: 1 }));
    expect(error).toBeInstanceOf(MutationError);
    expect((error as MutationError).errors).toEqual(["invalid attributes"]);
    expect(urls).toHaveLength(1);
  });

  test("uses structured rejection codes when no error message is present", async () => {
    let calls = 0;
    const details = {
      base: [{ error: "new_server_code" }, { error: "venue_capacity_overage" }],
    };
    const c = client(async () => {
      calls++;
      return response(422, {
        data: {
          addPiece: {
            errors: [],
            errorDetails: details,
          },
        },
      });
    });

    const error = await rejection(c.mutate("addPiece", "errors", { itemId: 1 }));
    expect(error).toBeInstanceOf(MutationError);
    expect((error as MutationError).errors).toEqual([]);
    expect((error as MutationError).errorDetails).toEqual(details);
    expect(error.message).toContain("new_server_code");
    expect(error.message).toContain("venue_capacity_overage");
    expect(error.message).toContain("that venue is full");
    expect(error.message).not.toContain("HTTP 422");
    expect(calls).toBe(1);
  });

  test("uses the HTTP status when a rejection has no messages or detail codes", async () => {
    const c = client(async () => response(422, { data: { addPiece: { errors: [] } } }));

    const error = await rejection(c.mutate("addPiece", "errors", { itemId: 1 }));
    expect(error).toBeInstanceOf(MutationError);
    expect(error.message).toContain("HTTP 422");
  });

  test("retries exactly one actual HTTP 419", async () => {
    let posts = 0;
    let csrfGets = 0;
    const c = client(async (url) => {
      if (url.endsWith("/csrf_token")) {
        csrfGets++;
        return response(200, { token: "csrf-new" });
      }
      posts++;
      if (posts === 1) return response(419, { httpErrorCode: 419 });
      return response(200, { data: { addPiece: { errors: [], piece: { id: 9 } } } });
    });

    await expect(c.mutate("addPiece", "errors piece { id }", { itemId: 1 })).resolves.toMatchObject(
      { piece: { id: 9 } },
    );
    expect(posts).toBe(2);
    expect(csrfGets).toBe(1);
  });

  test("stops after a second HTTP 419", async () => {
    let posts = 0;
    let csrfGets = 0;
    const c = client(async (url) => {
      if (url.endsWith("/csrf_token")) {
        csrfGets++;
        return response(200, { token: "csrf-new" });
      }
      posts++;
      return response(419, { httpErrorCode: 419 });
    });

    expect(await rejection(c.mutate("addPiece", "errors", { itemId: 1 }))).toBeInstanceOf(
      MutationError,
    );
    expect(posts).toBe(2);
    expect(csrfGets).toBe(1);
  });

  test("does not retry a logical 419 inside HTTP 200", async () => {
    let calls = 0;
    const c = client(async () => {
      calls++;
      return response(200, { httpErrorCode: 419 });
    });

    expect(await rejection(c.mutate("addPiece", "errors", { itemId: 1 }))).toBeInstanceOf(
      MutationError,
    );
    expect(calls).toBe(1);
  });

  test("a persistence warning does not replay a successful mutation", async () => {
    let calls = 0;
    const warnings: string[] = [];
    const originalError = console.error;
    console.error = (message?: unknown) => warnings.push(String(message));
    try {
      const c = new ForkableClient({
        session: session(),
        fetchImpl: async () => {
          calls++;
          return response(200, { data: { addPiece: { errors: [] } } }, ["sticky=two; Path=/"]);
        },
        onSessionChange: async () => {
          throw new Error("disk full");
        },
      });

      await expect(c.mutate("addPiece", "errors", { itemId: 1 })).resolves.toBeTruthy();
      expect(calls).toBe(1);
      expect(warnings).toEqual(["session persistence failed: disk full"]);
    } finally {
      console.error = originalError;
    }
  });
});

describe("query transport", () => {
  test("concurrent reads share only exact requests for the same credentials and delegation", async () => {
    let calls = 0;
    const fetchImpl: FetchImpl = async () => response(200, { data: { value: ++calls } });
    const read = (patch: Partial<SessionRecord> = {}, id = 1) =>
      new ForkableClient({
        session: { ...session(), ...patch },
        fetchImpl,
        shareReads: true,
      }).query("value", { id });
    const [first, joined, ...others] = await Promise.all([
      read(),
      read(),
      read({ cookie: "other" }),
      read({ csrf: "other" }),
      read({ delegationSessionId: "other" }),
      read({}, 2),
      client(fetchImpl).query("value", { id: 1 }),
    ]);
    expect(joined).toBe(first);
    const distinct = new Set([first, ...others]);
    expect(distinct.size).toBe(1 + others.length);
    expect(distinct.has(await read())).toBe(false);
  });

  test("a shared read rotates once for dependent requests on both clients", async () => {
    const cookies: string[] = [];
    let rotations = 0;
    const create = () =>
      new ForkableClient({
        session: session(),
        shareReads: true,
        onSessionChange: async () => {
          rotations++;
        },
        fetchImpl: async (_, init) => {
          cookies.push(new Headers(init?.headers).get("cookie")!);
          return response(
            200,
            { data: { value: 1 } },
            cookies.length === 1 ? ["sticky=two; Path=/"] : [],
          );
        },
      });
    const a = create(),
      b = create();
    await Promise.all([a.query("value"), b.query("value")]);
    await b.query("value");
    expect(rotations).toBe(1);
    expect(cookies).toEqual([session().cookie, session().cookie.replace("one", "two")]);
  });

  test("a post-write read cannot join an earlier request, even if the write outcome is unknown", async () => {
    let calls = 0;
    const first = Promise.withResolvers<Response>();
    const reader = new ForkableClient({
      session: session(),
      shareReads: true,
      fetchImpl: async () =>
        ++calls === 1 ? first.promise : response(200, { data: { value: calls } }),
    });
    const stale = reader.query("value");
    const writer = client(async () => response(503, {}));
    await expect(writer.mutate("removePiece", "errors", {})).rejects.toBeInstanceOf(
      MutationOutcomeUnknownError,
    );
    const fresh = reader.query("value");
    first.resolve(response(200, { data: { value: 1 } }));
    expect(await Promise.all([stale, fresh])).toEqual([1, 2]);
  });

  test("shared failures are evicted before a retry", async () => {
    let calls = 0;
    const reader = new ForkableClient({
      session: session(),
      shareReads: true,
      fetchImpl: async () =>
        ++calls === 1 ? response(422, {}) : response(200, { data: { value: calls } }),
    });
    const results = await Promise.allSettled([reader.query("value"), reader.query("value")]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(await reader.query("value")).toBe(2);
  });

  test("retries one transport failure", async () => {
    let calls = 0;
    let redirect: RequestRedirect | undefined;
    const c = client(async (_url, init) => {
      calls++;
      redirect = init?.redirect;
      if (calls === 1) throw new TypeError("reset");
      return response(200, { data: { me: { id: 7 } } });
    });

    await expect(c.query("me", undefined, "id")).resolves.toEqual({ id: 7 });
    expect(calls).toBe(2);
    expect(redirect).toBe("follow");
  });
});
