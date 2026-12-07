import type Database from "better-sqlite3";
import { kstInstant, kstLocalDate } from "../daily-loop-time.js";
import type { AttentionItem } from "./attention.js";
import { readWorkboard } from "./projection.js";

type Phase = "am" | "pm";
type ObservedWork = {
  work_id: string;
  source_key: string;
  summary: string;
  evidence_ref: string;
  state: AttentionItem["disposition"];
  rank: AttentionItem["rank"];
  observed_at: string;
};
type Snapshot = { captured_at: string; works_json: string };
export type DeltaClassification = "resolved" | "unresolved" | "newly_observed" | "not_comparable" | "unchanged";
export type WorkboardCompanyDelta = {
  kst_date: string;
  am_captured_at: string | null;
  pm_captured_at: string | null;
  comparison: "available" | "missing_am" | "missing_pm";
  works: {
    work_id: string;
    classification: DeltaClassification;
    am: ObservedWork | null;
    pm: ObservedWork | null;
  }[];
};

function snapshot(db: Database.Database, date: string, phase: Phase, at: string): Snapshot | undefined {
  return db.prepare(`SELECT captured_at, works_json FROM workboard_company_observations
    WHERE kst_date=? AND phase=? AND captured_at<=?`).get(date, phase, at) as Snapshot | undefined;
}

/** Collector operation. Capture evidence already written by admitted workboard sources. */
export function captureCompanyObservation(db: Database.Database, phase: Phase, now: Date): number {
  const date = kstLocalDate(now);
  const at = now.toISOString();
  const start = kstInstant(date, phase === "am" ? 9 : 18, 0).toISOString();
  if (at < start || (phase === "am" && now >= kstInstant(date, 12, 0))) {
    throw new Error("WORKBOARD_COMPANY_OBSERVATION_WINDOW");
  }
  const from = Date.parse(start);
  return db.transaction(() => {
    const existing = db.prepare("SELECT captured_at, works_json FROM workboard_company_observations WHERE kst_date=? AND phase=?")
      .get(date, phase) as Snapshot | undefined;
    // Retry comparisons evaluate clock-sensitive attention ranks at the original capture instant.
    const works: ObservedWork[] = [];
    for (const row of readWorkboard(db, existing ? new Date(existing.captured_at) : now).works) {
      const received = Date.parse(row.received_at);
      if (!Number.isFinite(received) || received < from || received > now.getTime() ||
        Date.parse(row.source_at) > now.getTime() || row.warning !== null) continue;
      works.push({
        work_id: row.work_id,
        source_key: row.source_key,
        summary: row.summary,
        evidence_ref: row.evidence_ref,
        state: row.state,
        rank: row.attention.rank,
        observed_at: new Date(received).toISOString(),
      });
    }
    if (works.length === 0) throw new Error("WORKBOARD_COMPANY_OBSERVATION_UNAVAILABLE");
    const data = JSON.stringify(works);
    if (existing) {
      if (existing.captured_at > at || existing.works_json !== data) throw new Error("WORKBOARD_COMPANY_OBSERVATION_CONFLICT");
    } else {
      db.prepare("INSERT INTO workboard_company_observations VALUES (?, ?, ?, ?)").run(date, phase, at, data);
    }
    return works.length;
  }).immediate();
}

function classify(am: ObservedWork | null, pm: ObservedWork | null, amSources: ReadonlySet<string>): DeltaClassification {
  if (!pm || pm.state === "unknown") return "not_comparable";
  if (!am) return amSources.has(pm.source_key) ? "newly_observed" : "not_comparable";
  if (am.source_key !== pm.source_key || am.state === "unknown") return "not_comparable";
  if (am.state !== "verified" && pm.state === "verified") return "resolved";
  if (pm.state !== "verified") return "unresolved";
  return "unchanged";
}

export function readCompanyDelta(db: Database.Database, now: Date): WorkboardCompanyDelta {
  const kst_date = kstLocalDate(now);
  const at = now.toISOString();
  const am = snapshot(db, kst_date, "am", at);
  const pm = snapshot(db, kst_date, "pm", at);
  const rows = (value: Snapshot | undefined) => new Map(
    (value ? JSON.parse(value.works_json) as ObservedWork[] : []).map(row => [row.work_id, row]),
  );
  const morning = rows(am);
  const evening = rows(pm);
  const amSources = new Set([...morning.values()].map(row => row.source_key));
  return {
    kst_date,
    am_captured_at: am?.captured_at ?? null,
    pm_captured_at: pm?.captured_at ?? null,
    comparison: !am ? "missing_am" : !pm ? "missing_pm" : "available",
    works: [...new Set([...morning.keys(), ...evening.keys()])].map(work_id => {
      const before = morning.get(work_id) ?? null;
      const after = evening.get(work_id) ?? null;
      return {
        work_id, am: before, pm: after,
        classification: am && pm ? classify(before, after, amSources) : "not_comparable",
      };
    }),
  };
}
