import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { secondBrainReadProviderInstance } from "../second-brain-adapter.js";
import type { SecondBrainReadOutcome } from "../second-brain-adapter-types.js";
import { DASHBOARD_SCHEMA_VERSION } from "./contracts.js";
import { DASHBOARD_ERROR_CODES, writeDashboardError, writeDashboardJson } from "./http.js";
import { sessionMatchesCsrf, type DashboardSessionStore } from "./session.js";

const OBSERVATION_TTL_MS = 60_000;
const UNKNOWN_FACTS = {
  tenant: "unknown", account: "unknown", scopes: "unknown", expiry: "unknown",
  credential_state: "unknown", network_cause: "unknown",
} as const;

type Failure = "offline" | "invalid" | "unavailable" | "stale" | "read_error";
type State = "pending" | "success" | "failure";
type Attempt = { readonly order: number; readonly at: string };
type History = {
  providerInstance?: string;
  providerRevision?: number;
  latest?: Attempt & { state: State; freshUntil: number };
  success?: Attempt;
  failure?: Attempt & { reason: Failure };
};

function evidenceFor(outcome: SecondBrainReadOutcome | undefined) {
  if (outcome?.kind === "current" || outcome?.kind === "stale") return outcome.evidence;
  if (outcome?.kind === "conflicts") return outcome.conflicts.flatMap(({ left, right }) => [left, right]);
  return [];
}

function failureFor(outcome: SecondBrainReadOutcome | undefined): Failure | undefined {
  if (outcome === undefined) return "read_error";
  if (outcome.kind === "current" || outcome.kind === "no_data" || outcome.kind === "conflicts") return undefined;
  return outcome.kind;
}

export class ConnectionHealth {
  private sessionId: string | undefined;
  private history: History = {};
  private order = 0;

  constructor(private readonly session: DashboardSessionStore, private readonly clock: () => Date) {}

  async observe(read: () => Promise<SecondBrainReadOutcome>): Promise<SecondBrainReadOutcome> {
    const history = this.currentHistory();
    const providerAtStart = history.providerInstance;
    const providerRevision = history.providerRevision;
    const now = this.clock();
    const attempt = { order: ++this.order, at: now.toISOString() };
    history.latest = { ...attempt, state: "pending", freshUntil: now.getTime() + OBSERVATION_TTL_MS };
    let outcome: SecondBrainReadOutcome | undefined;
    try {
      outcome = await read();
      return outcome;
    } finally {
      if (this.currentHistory() === history) this.finish(history, attempt, providerAtStart, providerRevision, outcome);
    }
  }

  snapshot() {
    const history = this.currentHistory();
    const now = this.clock();
    const latest = history.latest;
    const secondBrain = latest === undefined ? { observation: "unobserved" } : {
      observation: "observed",
      state: latest.state,
      provider_instance: history.providerInstance ?? "unknown",
      freshness: now.getTime() < latest.freshUntil ? "fresh" : "stale",
      fresh_until: new Date(latest.freshUntil).toISOString(),
      last_attempt_at: latest.at,
      last_success_at: history.success?.at ?? null,
      last_failure_at: history.failure?.at ?? null,
      last_failure_outcome: history.failure?.reason ?? null,
    };
    return {
      schema_version: DASHBOARD_SCHEMA_VERSION,
      resource: "connections",
      checked_at: now.toISOString(),
      providers: [
        { provider: "second_brain", ...UNKNOWN_FACTS, ...secondBrain },
        ...["drive", "mail", "notion"].map(provider => ({ provider, observation: "unobserved", ...UNKNOWN_FACTS })),
      ],
    };
  }

  private currentHistory(): History {
    const sessionId = this.session.authenticatedSessionId();
    if (this.sessionId !== sessionId) {
      this.sessionId = sessionId;
      this.history = {};
    }
    return this.history;
  }

  private finish(history: History, attempt: Attempt, providerAtStart: string | undefined,
    providerRevision: number | undefined, outcome: SecondBrainReadOutcome | undefined): void {
    const evidence = evidenceFor(outcome);
    const providerId = outcome === undefined ? undefined : secondBrainReadProviderInstance(outcome)
      ?? (outcome.kind === "no_data" ? outcome.generation?.provider_instance_id
        : evidence[0]?.record?.generation.provider_instance_id);
    const instance = providerId === undefined ? providerAtStart : `sha256:${createHash("sha256")
      .update("orca-jarvis/connection-health/provider-instance/v1\0").update(providerId).digest("hex")}`;
    const latest = history.latest?.order === attempt.order;
    if (!latest && providerRevision !== history.providerRevision) return;
    if (instance !== history.providerInstance) {
      // An older completion cannot change the identity of the active observation.
      if (!latest || providerId === undefined) return;
      history.providerInstance = instance;
      history.providerRevision = attempt.order;
      delete history.success;
      delete history.failure;
    }
    const reason = failureFor(outcome);
    if (reason === undefined && (history.success?.order ?? 0) < attempt.order) history.success = attempt;
    if (reason !== undefined && (history.failure?.order ?? 0) < attempt.order) history.failure = { ...attempt, reason };
    if (latest) {
      const evidenceDeadlines = evidence.map(item => Date.parse(item.freshness.fresh_until));
      if (outcome?.kind === "no_data") evidenceDeadlines.push(Date.parse(outcome.fresh_until));
      const started = Date.parse(attempt.at);
      const freshUntil = reason === "stale" ? started
        : Math.min(started + OBSERVATION_TTL_MS, ...evidenceDeadlines.filter(Number.isFinite));
      history.latest = { ...attempt, state: reason === undefined ? "success" : "failure", freshUntil };
    }
  }
}

export function tryHandleConnectionHealth(input: {
  path: string; request: IncomingMessage; response: ServerResponse; requestId: string;
  session: DashboardSessionStore; connectionHealth: ConnectionHealth;
}): boolean {
  if (input.path !== "/api/v1/connections") return false;
  if (!sessionMatchesCsrf(input.session, input.request.headers["x-jarvis-csrf"])) {
    writeDashboardError(input.response, {
      status: 403, code: DASHBOARD_ERROR_CODES.LOCAL_SESSION_REQUIRED, requestId: input.requestId,
    });
    return true;
  }
  writeDashboardJson(input.response, { status: 200, body: input.connectionHealth.snapshot(), requestId: input.requestId });
  return true;
}
