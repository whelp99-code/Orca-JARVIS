import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PRODUCT_HUB_PROBE_BUDGET_MS } from "../../src/product-hub-budget.js";
import { createCrmCandidateReader } from "../../src/integration/crm-candidate-reader.js";
import { createPriceFinanceRuntime, type PriceHttpExchange } from "../../src/integration/price-finance-production.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("Core5 acceptance fixes in Orca-JARVIS (G-02, G-07)", () => {
  it.each(["available", "timeout"])("G-02: preserves CRM metadata when review cards are %s", async (cards) => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-g02-"));
    roots.push(root);
    const keyFile = join(root, "crm.key");
    writeFileSync(keyFile, "synth-crm-reader-key-0123456789abcdef", { mode: 0o600 });
    const ws = "11111111-2222-4333-8444-555555555555";
    const candId = `mail-candidate-${"a".repeat(64)}`;
    const exchange = vi.fn<PriceHttpExchange>(async (input) => {
      if (input.url.pathname === "/api/cwos/v2/mail-candidates/count") {
        return { status: 200, body: JSON.stringify({ workspaceId: ws, count: 1 }) };
      }
      if (input.url.pathname === "/api/cwos/v2/mail-candidates") {
        return {
          status: 200,
          body: JSON.stringify({
            workspaceId: ws, count: 1,
            candidates: [{ id: candId, status: "CANDIDATE", confirmed: false, freshness: "producer_unverified", createdAt: "2026-12-13T09:00:00.000Z" }],
          }),
        };
      }
      if (input.url.pathname === "/api/cwos/v2/mail-candidates/review-cards") {
        if (cards === "timeout") throw new DOMException("Review cards timed out", "TimeoutError");
        return {
          status: 200,
          body: JSON.stringify({
            workspaceId: ws, count: 1,
            cards: [{
              candidateId: candId, candidateStatus: "CANDIDATE", confirmed: false, freshness: "producer_unverified",
              createdAt: "2026-12-13T09:00:00.000Z", reviewOutcome: "LINKED", accountId: "acct-hanbit-synth-001",
              engagementId: "eng-blro-synth-s1", workLinkId: "mail-link:1", quoteDraftIds: ["fnv1a32:aa773bd1"],
              renewalDraftIds: ["renewal-blro-synth-s1"], approvalStatus: "NOT_APPROVED",
            }],
          }),
        };
      }
      return { status: 404, body: "{}" };
    });
    const reader = createCrmCandidateReader({
      base_url: "http://127.0.0.1:4316",
      key_file: keyFile,
      workspace_id: ws,
      principal: "jarvis-reader",
    }, exchange);
    const result = await reader.read(new AbortController().signal);
    expect(result.candidate_count).toBe(1);
    const enrichment = exchange.mock.calls.find(([input]) => input.url.pathname.endsWith("/review-cards"))?.[0];
    expect(enrichment?.timeoutMs).toBeLessThan(PRODUCT_HUB_PROBE_BUDGET_MS);
    expect(result.recent[0]?.id).toBe(candId);
    if (cards === "timeout") {
      expect(result).not.toHaveProperty("review_cards");
      return;
    }
    expect(result.review_cards).toHaveLength(1);
    expect(result.review_cards?.[0]?.engagementId).toBe("eng-blro-synth-s1");
    expect(result.review_cards?.[0]?.approvalStatus).toBe("NOT_APPROVED");
  });

  it("G-07: allows isolated loopback Price port only when JARVIS_ALLOW_ISOLATED_PRICE_LOOPBACK=1", async () => {
    const root = mkdtempSync(join(tmpdir(), "jarvis-g07-"));
    roots.push(root);
    const company = `company_${"c".repeat(32)}`;
    const cred = join(root, "price.json");
    writeFileSync(cred, JSON.stringify({
      origin: "http://127.0.0.1:44999",
      company_id: company,
      username: `jarvis_price_read_${company}`,
      password: "isolated-test-password",
      user_id: `user_${"d".repeat(32)}`,
    }), { mode: 0o600 });

    // Without opt-in env, non-4382 port stays strictly rejected
    expect(() => createPriceFinanceRuntime(cred)).toThrowError(/PRICE_READ_CREDENTIAL_INVALID/);

    // With explicit isolated loopback opt-in, loopback port works and rejects non-loopback
    vi.stubEnv("JARVIS_ALLOW_ISOLATED_PRICE_LOOPBACK", "1");
    const wire = vi.fn<PriceHttpExchange>(async (input) => {
      if (input.url.pathname === "/api/login") {
        return { status: 200, cookie: "price_session=iso", body: JSON.stringify({ csrf: "iso-csrf", companies: [{ id: company, role: "viewer" }] }) };
      }
      if (input.url.pathname === "/api/logout") return { status: 200, body: '{"ok":true}' };
      return { status: 200, body: '{"items":[],"read_only":true,"live_source_checked":false}' };
    });
    const rt = createPriceFinanceRuntime(cred, wire);
    try {
      await rt.reader.read({ company_id: company, period_start: "2026-12-01", period_end: "2026-12-31", view: "discrepancy" });
      expect(wire.mock.calls[0]?.[0].url.origin).toBe("http://127.0.0.1:44999");
    } finally {
      await rt.close();
    }

    const remoteCred = join(root, "remote.json");
    writeFileSync(remoteCred, JSON.stringify({
      origin: "http://example.com:44999",
      company_id: company,
      username: `jarvis_price_read_${company}`,
      password: "isolated-test-password",
      user_id: `user_${"d".repeat(32)}`,
    }), { mode: 0o600 });
    expect(() => createPriceFinanceRuntime(remoteCred)).toThrowError(/PRICE_READ_CREDENTIAL_INVALID/);
  });
});
