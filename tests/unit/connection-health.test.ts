import { expect, it } from "vitest";
import { ConnectionHealth } from "../../src/dashboard/connection-health.js";
import { createDashboardSession } from "../../src/dashboard/session.js";
import type { SecondBrainReadOutcome } from "../../src/second-brain-adapter-types.js";

const START = Date.parse("2026-09-01T00:00:00.000Z");

function setup() {
  let now = START;
  let owner = "owner-a";
  const clock = () => new Date(now);
  const health = new ConnectionHealth({ ...createDashboardSession(), authenticatedSessionId: () => owner }, clock);
  const success = (provider = "provider-a"): Promise<SecondBrainReadOutcome> => Promise.resolve({
    kind: "no_data", checked_at: clock().toISOString(), fresh_until: new Date(now + 60_000).toISOString(),
    generation: { provider_instance_id: provider, generation_id: "generation", generation_manifest_digest: "manifest",
      vault_head: "head", vault_tree: "tree", tombstone_sequence: 0, tombstone_set_root: "root" },
  });
  const failure = (): Promise<SecondBrainReadOutcome> => Promise.resolve({
    kind: "unavailable", checked_at: clock().toISOString(), code: "private error string",
  });
  return { health, clock, success, failure, snapshot: () => health.snapshot().providers[0],
    advance: (ms: number) => { now += ms; }, changeOwner: () => { owner = "owner-b"; } };
}

it("ages a successful observation and preserves it as history after a newer failure", async () => {
  const { health, success, failure, snapshot, clock, advance } = setup();
  await health.observe(success);
  expect(snapshot()).toMatchObject({ state: "success", freshness: "fresh", last_success_at: clock().toISOString() });
  advance(60_000);
  expect(snapshot()).toMatchObject({ state: "success", freshness: "stale" });
  await health.observe(failure);
  expect(snapshot()).toMatchObject({ state: "failure", freshness: "fresh", last_attempt_at: clock().toISOString(),
    last_failure_at: clock().toISOString(), last_failure_outcome: "unavailable",
    last_success_at: new Date(START).toISOString() });
  expect(JSON.stringify(snapshot())).not.toContain("private error string");
});

it("records a stale provider read as stale immediately", async () => {
  const { health, snapshot, clock } = setup();
  await health.observe(async () => ({ kind: "stale", code: "SECOND_BRAIN_EVIDENCE_STALE",
    checked_at: clock().toISOString(), evidence: [] }));
  expect(snapshot()).toMatchObject({ state: "failure", freshness: "stale", last_failure_outcome: "stale" });
});

it("drops history on known provider and session changes, including in-flight observations", async () => {
  const { health, success, failure, snapshot, changeOwner } = setup();
  await health.observe(success);
  const identity = snapshot();
  await health.observe(failure);
  await health.observe(() => success("provider-b"));
  expect(snapshot()).toMatchObject({ state: "success", last_failure_at: null });
  expect(snapshot()).not.toMatchObject({ provider_instance: Reflect.get(identity!, "provider_instance") });

  const later = Promise.withResolvers<SecondBrainReadOutcome>();
  const pending = health.observe(() => later.promise);
  changeOwner();
  expect(snapshot()).toMatchObject({ observation: "unobserved" });
  later.resolve(await failure());
  await pending;
  expect(snapshot()).toMatchObject({ observation: "unobserved" });
  await health.observe(failure);
  expect(snapshot()).toMatchObject({ provider_instance: "unknown", last_success_at: null });
});

it("keeps older thrown failures on the same identity without changing the latest-started state", async () => {
  const { health, success, snapshot, advance } = setup();
  await health.observe(success);
  advance(100);
  const older = Promise.withResolvers<SecondBrainReadOutcome>();
  const pending = health.observe(() => older.promise);
  expect(snapshot()).toMatchObject({ state: "pending" });
  advance(100);
  await health.observe(success);
  const rejected = expect(pending).rejects.toThrow("private thrown error");
  older.reject(new Error("private thrown error"));
  await rejected;
  expect(snapshot()).toMatchObject({ state: "success", last_failure_outcome: "read_error",
    last_failure_at: new Date(START + 100).toISOString(), last_attempt_at: new Date(START + 200).toISOString() });
  expect(JSON.stringify(snapshot())).not.toContain("private thrown error");
});

it("keeps the newer failure current when an older success finishes later", async () => {
  const { health, success, failure, snapshot, advance } = setup();
  await health.observe(success);
  const older = Promise.withResolvers<SecondBrainReadOutcome>();
  advance(100);
  const pending = health.observe(() => older.promise);
  advance(100);
  await health.observe(failure);
  older.resolve(await success());
  await pending;
  expect(snapshot()).toMatchObject({ state: "failure", last_failure_at: new Date(START + 200).toISOString(),
    last_success_at: new Date(START + 100).toISOString() });
});

it("drops an older thrown read when the provider changes while it is in flight", async () => {
  const { health, success, snapshot } = setup();
  await health.observe(success);
  const older = Promise.withResolvers<SecondBrainReadOutcome>();
  const pending = health.observe(() => older.promise);
  await health.observe(() => success("provider-b"));
  const rejected = expect(pending).rejects.toThrow("old provider error");
  older.reject(new Error("old provider error"));
  await rejected;
  expect(snapshot()).toMatchObject({ state: "success", last_failure_at: null, last_failure_outcome: null });
});
