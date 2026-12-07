import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { readWorkboardResponse } from "../../src/dashboard/workboard-routes.js";
import { captureCompanyObservation, readCompanyDelta } from "../../src/workboard/company-delta.js";
import { importCompanyMap } from "../../src/workboard/company-map.js";
import { sessionKey, workKey, type WorkEvent } from "../../src/workboard/contracts.js";
import { WorkboardStore } from "../../src/workboard/store.js";

const source = { host: "test", app: "work", scope: "local", generation: "one" };
const am = new Date("2026-12-08T00:00:00.000Z");
const pm = new Date("2026-12-08T09:00:00.000Z");

function setup() {
  const db = new Database(":memory:");
  const store = new WorkboardStore(db);
  for (const migration of ["100_workboard_purpose", "101_workboard_attention", "113_workboard_company_map"]) {
    db.exec(readFileSync(new URL(`../../migrations/${migration}.sql`, import.meta.url), "utf8"));
  }
  const observe = (id: string, at: Date, state: WorkEvent["state"], generation = source.generation) => {
    const receivedAt = at.toISOString();
    const origin = { ...source, generation };
    store.ingest({
      source: origin, eventId: `${id}:${receivedAt}`, sequence: at.getTime(), sessionId: id, incarnation: "run",
      taskId: id, receivedAt, sourceAt: receivedAt, state, summary: id, evidenceRef: `source/issue/${id}`,
      ...(id === "one" ? { parent: { source, sessionId: "session-parent" } } : {}),
    } satisfies WorkEvent);
    return workKey(sessionKey(origin, id), id);
  };
  return { db, observe };
}

it("projects explicitly evidenced many-to-many relationships without duplicating work or inferring owners and dependencies", () => {
  const { db, observe } = setup();
  try {
    const first = observe("one", am, "blocked");
    const second = observe("two", am, "running");
    const third = observe("three", am, "waiting");
    const evidence_ref = "signed source extract #42";
    const map = {
      schema_version: 1, revision: 1,
      areas: ["operations", "delivery"].map(name => ({ area_id: name, name, evidence_ref })),
      memberships: [
        { work_id: first, area_id: "operations", evidence_ref },
        { work_id: first, area_id: "delivery", evidence_ref },
        { work_id: second, area_id: "delivery", evidence_ref },
      ],
      owners: [{ work_id: first, owner_id: "person-42", name: "Operator", evidence_ref }],
      dependencies: [second, third].map(predecessor_id => ({ predecessor_id, successor_id: first, evidence_ref })),
    };
    expect(importCompanyMap(db, map)).toBe(1);
    expect(importCompanyMap(db, map)).toBe(1);
    expect(() => importCompanyMap(db, { ...map, owners: [] })).toThrow("REVISION_CONFLICT");
    expect(() => importCompanyMap(db, {
      ...map, revision: 2, memberships: [...map.memberships, { work_id: "missing", area_id: "delivery", evidence_ref }],
    })).toThrow("UNLINKED_REFERENCE");
    db.pragma("query_only = ON");
    const result = readWorkboardResponse(db, am);
    expect(result.company_map).toMatchObject({
      observed_work_count: 3, unlinked_work_count: 1,
      areas: [{ observed_work_count: 1 }, { observed_work_count: 2 }],
      links: {
        [first]: { area_ids: ["operations", "delivery"], owner: map.owners[0], dependencies: map.dependencies },
        [third]: { area_ids: [], owner: null, dependencies: [map.dependencies[1]] },
      },
    });
    expect(result.groups.flatMap(group => group.works)).toHaveLength(3);
  } finally {
    db.close();
  }
});

it("compares only same-KST-day captured evidence and never treats missing work or a generation change as resolution", () => {
  const { db, observe } = setup();
  try {
    expect(() => captureCompanyObservation(db, "am", am)).toThrow("OBSERVATION_UNAVAILABLE");
    expect(() => captureCompanyObservation(db, "pm", am)).toThrow("OBSERVATION_WINDOW");
    expect(readCompanyDelta(db, pm).comparison).toBe("missing_am");
    const resolved = observe("one", am, "blocked");
    const omitted = observe("two", am, "blocked");
    const stillOpen = observe("three", am, "blocked");
    observe("four", am, "blocked");
    expect(captureCompanyObservation(db, "am", am)).toBe(4);
    expect(captureCompanyObservation(db, "am", am)).toBe(4);
    observe("extra-am", new Date(am.getTime() + 1000), "running");
    expect(() => captureCompanyObservation(db, "am", new Date(am.getTime() + 1000))).toThrow("OBSERVATION_CONFLICT");
    expect(readCompanyDelta(db, pm).comparison).toBe("missing_pm");
    observe("one", pm, "verified");
    observe("three", pm, "claimed_done");
    const changedGeneration = observe("four", pm, "verified", "two");
    const added = observe("five", pm, "running");
    expect(captureCompanyObservation(db, "pm", pm)).toBe(4);
    const result = readCompanyDelta(db, pm);
    expect(result).toMatchObject({ comparison: "available", kst_date: "2026-12-08" });
    const classes = Object.fromEntries(result.works.map(row => [row.work_id, row.classification]));
    expect(classes).toMatchObject({
      [resolved]: "resolved", [omitted]: "not_comparable", [stillOpen]: "unresolved",
      [changedGeneration]: "not_comparable", [added]: "newly_observed",
    });
    expect(readCompanyDelta(db, new Date("2026-12-08T15:00:00.000Z"))).toMatchObject({
      kst_date: "2026-12-09", comparison: "missing_am", works: [],
    });
  } finally {
    db.close();
  }
});

it("keeps clock-derived ranks out of capture retry comparisons", () => {
  const { db, observe } = setup();
  try {
    observe("one", am, "running");
    expect(captureCompanyObservation(db, "am", am)).toBe(1);
    const later = new Date(am.getTime() + 10 * 60_000);
    expect(captureCompanyObservation(db, "am", later)).toBe(1);
    observe("two", new Date(am.getTime() + 5 * 60_000), "running");
    expect(() => captureCompanyObservation(db, "am", later)).toThrow("OBSERVATION_CONFLICT");
  } finally {
    db.close();
  }
});
