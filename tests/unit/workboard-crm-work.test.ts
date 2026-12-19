import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { projectCrmWork, type CrmWorkItem } from "../../src/workboard/adapters/crm-work.js";
import { PurposeStore } from "../../src/workboard/purpose-store.js";
import { WorkboardStore } from "../../src/workboard/store.js";

function store(): WorkboardStore {
  const board = new WorkboardStore(new Database(":memory:"));
  board.db.exec(readFileSync(resolve("migrations/100_workboard_purpose.sql"), "utf8"));
  board.db.exec(readFileSync(resolve("migrations/101_workboard_attention.sql"), "utf8"));
  return board;
}

const item = (id: string, over: Partial<CrmWorkItem> = {}): CrmWorkItem => ({
  id, kind: "engagement", title: "합성 업무", account: "합성 고객", stage: "DELIVERY", due: null, amountKrw: null,
  sourceAt: "2026-12-01T00:00:00.000Z", ...over,
});
const receivable = item("fin-1", { kind: "receivable", stage: null, due: "2026-12-10T00:00:00.000Z", amountKrw: 1_100_000 });
const at = (hour: number, open: CrmWorkItem[]) => ({ observedAt: `2026-12-19T${String(hour).padStart(2, "0")}:00:00.000Z`, open });
const summaries = (board: WorkboardStore) => board.works().map(work => work.summary);

describe("CRM work projection", () => {
  it("lists engagements and asks for attention only where someone has to act", () => {
    const board = store();
    expect(projectCrmWork(board, at(1, [item("eng-1"), receivable]))).toMatchObject({ open: 2, opened: 2, closed: 0 });
    expect(summaries(board)).toEqual(["수행: 합성 고객 · 합성 업무", "입금 확인: 합성 고객 · 합성 업무 · 1,100,000원"]);
    expect(board.db.prepare("SELECT work_id, wait_reason, deadline_at FROM workboard_attention").all())
      .toEqual([{ work_id: expect.stringContaining("fin-1"), wait_reason: "입금 확인", deadline_at: "2026-12-10T00:00:00.000Z" }]);
  });

  it("follows a stage change and removes work that left the CRM", () => {
    const board = store();
    projectCrmWork(board, at(1, [item("eng-1"), receivable]));
    expect(projectCrmWork(board, at(2, [item("eng-1", { stage: "BILLING" })]))).toMatchObject({ opened: 0, closed: 1 });
    expect(summaries(board)).toEqual(["청구: 합성 고객 · 합성 업무"]);
    expect(board.db.prepare("SELECT count(*) AS n FROM workboard_attention").get()).toEqual({ n: 0 });
  });

  it("closes purpose-bound work and accepts subsequent snapshots", () => {
    const board = store();
    const purposes = new PurposeStore(board.db);
    projectCrmWork(board, at(1, [receivable]));
    purposes.bind(String(board.works()[0]!.work_id), "project", "Confirm payment", { kind: "owner", ref: "owner:1" }, "spec:1");
    expect(projectCrmWork(board, at(2, []))).toMatchObject({ closed: 1 });
    expect(board.works()).toEqual([]);
    expect(board.db.prepare("SELECT work_id FROM workboard_purpose_bindings").all()).toEqual([]);
    expect(projectCrmWork(board, at(3, []))).toMatchObject({ closed: 0 });
  });

  it("stops asking for attention when an item becomes plain work", () => {
    const board = store();
    projectCrmWork(board, at(1, [item("x-1", { kind: "commitment", stage: null })]));
    projectCrmWork(board, at(2, [item("x-1")]));
    expect(board.works()).toMatchObject([{ state: "running" }]);
    expect(board.db.prepare("SELECT count(*) AS n FROM workboard_attention").get()).toEqual({ n: 0 });
  });

  it("accepts the same snapshot twice but refuses an older one", () => {
    const board = store();
    projectCrmWork(board, at(1, []));
    const latest = at(2, [item("eng-1")]);
    projectCrmWork(board, latest);
    expect(projectCrmWork(board, latest)).toMatchObject({ opened: 0, closed: 0 });
    expect(() => projectCrmWork(board, at(1, []))).toThrow("CRM_WORK_SNAPSHOT_STALE");
    expect(summaries(board)).toHaveLength(1);
  });

  it.each([
    ["an unknown stage", [item("eng-1", { stage: "ON_HOLD" })]],
    ["a repeated id", [item("eng-1"), item("eng-1")]],
    ["a fractional amount", [{ ...receivable, amountKrw: 0.5 }]],
  ])("rejects %s without changing the board", (_name, open) => {
    const board = store();
    projectCrmWork(board, at(1, [item("eng-9")]));
    expect(() => projectCrmWork(board, at(2, open))).toThrow("CRM_WORK_SNAPSHOT_INVALID");
    expect(summaries(board)).toHaveLength(1);
  });
});
