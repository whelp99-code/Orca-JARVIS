import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { request } from "undici";
import { expect, it } from "vitest";
import { createDashboardServer } from "../../src/dashboard/server.js";
import { createDashboardSession } from "../../src/dashboard/session.js";
import { createSecondBrainReadAdapter } from "../../src/second-brain-adapter.js";
import { createSecondBrainTransport } from "../../src/second-brain-transport.js";
import { cleanupFixtures, fixture, options } from "../fixtures/second-brain-transport-harness.js";
import { initialized } from "../helpers.js";

const CONNECTIONS = "/api/v1/connections";
const START = Date.parse("2026-09-01T00:00:00.000Z");

it("projects session-scoped health from negotiated Second Brain reads without probing on GET", async () => {
  const db = await initialized();
  const child = fixture({ adapterScenario: "schema4", schema4LexicalQuery: true,
    rawToolText: { method: "sb_open_conflicts", text: '{"secret":"fixture-error-private"}' } });
  const transport = createSecondBrainTransport(options(child));
  let now = START;
  const clock = () => new Date(now);
  let owner = createDashboardSession();
  const server = createDashboardServer({
    db, staticRoot: child.root, host: "127.0.0.1", port: 0, clock,
    sessionStore: {
      snapshot: () => owner.snapshot(),
      matches: token => owner.matches(token),
      authenticatedSessionId: () => owner.authenticatedSessionId(),
    },
    memoryAdapter: createSecondBrainReadAdapter({ transport, contract_profile: "schema4", clock,
      budgets: { max_hits: 8, max_excerpt_bytes: 1_024, max_total_bytes: 65_536, max_page_bytes: 1_048_576 },
      max_age_ms: 7 * 86_400_000, expiry_ms: 30 * 86_400_000 }),
  });
  const origin = `http://127.0.0.1:${server.address.port}`;
  async function call(path: string, token?: string, payload?: unknown) {
    const response = await request(origin + path, {
      method: payload === undefined ? "GET" : "POST",
      headers: { ...(token === undefined ? {} : { "X-JARVIS-CSRF": token }),
        ...(payload === undefined ? {} : { "Content-Type": "application/json", Origin: origin }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const raw = await response.body.text();
    return { status: response.statusCode, headers: response.headers, raw, body: JSON.parse(raw) };
  }
  const providerCalls = () => readFileSync(child.receipt, "utf8");
  const totalChanges = db.db.prepare("SELECT total_changes()").pluck();
  try {
    const token = owner.snapshot().csrf_token;
    const health = async () => {
      const calls = providerCalls();
      const writes = totalChanges.get();
      const response = await call(CONNECTIONS, token);
      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(providerCalls()).toBe(calls);
      expect(totalChanges.get()).toBe(writes);
      return response;
    };
    for (const candidate of [undefined, createDashboardSession().snapshot().csrf_token]) {
      const response = await call(CONNECTIONS, candidate);
      expect(response).toMatchObject({ status: 403, body: { error: { code: "LOCAL_SESSION_REQUIRED" } } });
      expect(response.body.providers).toBeUndefined();
    }
    expect((await call(CONNECTIONS, token, {})).status).toBe(404);
    const initial = await health();
    expect(initial.body).toMatchObject({ schema_version: 1, resource: "connections", providers:
      ["second_brain", "drive", "mail", "notion"].map(provider => ({ provider, observation: "unobserved",
        tenant: "unknown", account: "unknown", scopes: "unknown", expiry: "unknown",
        credential_state: "unknown", network_cause: "unknown" })) });
    expect(providerCalls()).toBe("");

    const empty = await call("/api/v1/memory/search", token, {
      schema_version: 1, query: "connection fixture query", limit: 8,
    });
    expect(empty).toMatchObject({ status: 200, body: { items: [] } });
    expect(providerCalls()).not.toContain('"name":"sb_read_page"');
    const emptyRead = (await health()).body.providers[0];
    expect(emptyRead).toMatchObject({ state: "success", provider_instance: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) });
    const search = await call("/api/v1/memory/search", token, {
      schema_version: 1, query: "Prefer cited evidence", limit: 8,
    });
    expect(search).toMatchObject({ status: 200, body: { state: "ready" } });
    expect(providerCalls()).toContain('"name":"sb_read_page"');
    const fresh = (await health()).body.providers[0];
    expect(fresh).toMatchObject({ observation: "observed", state: "success", freshness: "fresh",
      provider_instance: emptyRead.provider_instance, last_success_at: clock().toISOString() });

    now += 60_000;
    expect((await health()).body.providers[0]).toMatchObject({ state: "success", freshness: "stale" });
    expect((await call("/api/v1/memory/conflicts", token)).body.state).toBe("unavailable");
    const failed = await health();
    expect(failed.body.providers[0]).toMatchObject({ state: "failure", freshness: "fresh",
      last_attempt_at: clock().toISOString(), last_failure_at: clock().toISOString(), last_failure_outcome: "invalid",
      last_success_at: fresh.last_success_at, provider_instance: fresh.provider_instance });
    expect(failed.raw).not.toMatch(/fixture-error-private|connection fixture query|cited evidence|provider:task32/i);
    expect(failed.raw).not.toContain(token);

    owner = createDashboardSession();
    expect((await call(CONNECTIONS, token)).status).toBe(403);
    expect((await call(CONNECTIONS, owner.snapshot().csrf_token)).body.providers).toEqual(initial.body.providers);
  } finally {
    await server.drain();
    await transport.close();
    db.close();
    rmSync(dirname(db.filename), { recursive: true, force: true });
    cleanupFixtures();
  }
});
