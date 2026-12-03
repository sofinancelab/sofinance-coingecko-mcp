import { describe, expect, it, vi } from "vitest";
import { MarketDataError } from "../src/errors.js";
import { fetchJson } from "../src/data/http.js";
import { TtlCache } from "../src/data/cache.js";

describe("HTTP retry and TTL cache", () => {
  it("retries a 429 and then reads the body", async () => {
    const sleep = vi.fn(async () => undefined);
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) return new Response("{}", { status: 429, headers: { "retry-after": "0" } });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const body = await fetchJson("https://example.test/pools", { Accept: "application/json" }, { fetchFn, sleepFn: sleep });
    expect(body).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("does not retry a 404", async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls += 1;
      return new Response("nope", { status: 404 });
    };
    await expect(fetchJson("https://example.test/missing", {}, { fetchFn, sleepFn: async () => undefined })).rejects.toBeInstanceOf(
      MarketDataError,
    );
    expect(calls).toBe(1);
  });

  it("expires cache entries on the injected clock", () => {
    let now = 1_000;
    const cache = new TtlCache<string>(500, () => now);
    cache.set("pool", "one");
    expect(cache.get("pool")).toBe("one");
    now = 1_600;
    expect(cache.get("pool")).toBeUndefined();
  });
});
