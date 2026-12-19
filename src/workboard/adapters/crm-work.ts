import { sessionKey, sourceKey, workKey } from "../contracts.js";
import type { WorkboardStore } from "../store.js";
import { metadataEvent } from "./session-metadata.js";

/** CRM work projection. The CRM stays the source of truth; nothing here writes back to it. */
export const CRM_WORK_SOURCE = { host: "linux", app: "crm", scope: "work", generation: "v1" } as const;
export const CRM_WORK_URL = "https://jm-omachy.alpines-goldeye.ts.net:8448/work";

const KINDS = ["engagement", "commitment", "receivable", "payable"] as const;
type CrmWorkKind = typeof KINDS[number];
export type CrmWorkItem = {
  id: string; kind: CrmWorkKind; title: string; account: string | null; stage: string | null;
  due: string | null; amountKrw: number | null; sourceAt: string;
};
export type CrmWorkSnapshot = { observedAt: string; open: CrmWorkItem[] };
export type CrmWorkResult = { source: string; open: number; opened: number; closed: number };

const SOURCE_KEY = sourceKey(CRM_WORK_SOURCE);
const STAGES: Readonly<Record<string, string>> = {
  INQUIRY: "문의", DISCOVERY: "상담", PROPOSAL: "제안", NEGOTIATION: "협의", CONTRACTED: "수주",
  DELIVERY: "수행", ACCEPTANCE: "검수", BILLING: "청구", COLLECTION: "수금",
};
/** Only these need someone to act; an engagement alone is listed without asking for anything. */
const WAIT_REASON: Readonly<Record<CrmWorkKind, string | null>> = {
  engagement: null, commitment: "기한 있는 할 일", receivable: "입금 확인", payable: "지급 확인",
};

const instant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const textOrNull = (value: unknown): boolean => value === null || typeof value === "string";

function validItem(value: unknown): value is CrmWorkItem {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Partial<CrmWorkItem>;
  return typeof item.id === "string" && /^[\w.:-]{1,200}$/u.test(item.id)
    && KINDS.some(kind => kind === item.kind) && typeof item.title === "string"
    && textOrNull(item.account) && instant(item.sourceAt) && (item.due === null || instant(item.due))
    && (item.kind === "engagement" ? typeof item.stage === "string" && Object.hasOwn(STAGES, item.stage) : textOrNull(item.stage))
    && (item.amountKrw === null || Number.isSafeInteger(item.amountKrw));
}

function validate(snapshot: CrmWorkSnapshot): void {
  if (!instant(snapshot.observedAt) || !Array.isArray(snapshot.open) || !snapshot.open.every(validItem)
    || new Set(snapshot.open.map(item => item.id)).size !== snapshot.open.length) throw new Error("CRM_WORK_SNAPSHOT_INVALID");
}

function summaryOf(item: CrmWorkItem): string {
  const label = item.kind === "engagement" ? STAGES[item.stage ?? ""] : { commitment: "할 일", receivable: "입금 확인", payable: "지급 확인" }[item.kind];
  const amount = item.amountKrw === null ? "" : ` · ${item.amountKrw.toLocaleString("ko-KR")}원`;
  const text = `${label}: ${item.account ? `${item.account} · ` : ""}${item.title}`.replace(/\s+/gu, " ").trim();
  return `${text.length > 140 ? `${text.slice(0, 139)}…` : text}${amount}`;
}

/**
 * Replace the projected CRM work with this snapshot. Work that left the snapshot is recorded as verified and removed.
 * An older snapshot is refused, because it would close work that opened after it was taken.
 */
export function projectCrmWork(store: WorkboardStore, snapshot: CrmWorkSnapshot): CrmWorkResult {
  validate(snapshot);
  const sequence = Date.parse(snapshot.observedAt);
  const record = (id: string, kind: "open" | "close", summary: string, sourceAt: string, waiting: boolean): void => {
    store.ingest(metadataEvent(CRM_WORK_SOURCE, {
      sessionId: id, incarnation: "crm-work", eventId: `${kind}:${id}:${snapshot.observedAt}`, sequence,
      observedAt: snapshot.observedAt, sourceAt, taskId: id,
      state: kind === "close" ? "verified" : waiting ? "waiting" : "running", summary, evidenceRef: CRM_WORK_URL,
    }));
  };
  return store.db.transaction(() => {
    const source = store.db.prepare("SELECT last_successful_observation AS at FROM workboard_sources WHERE source_key=?")
      .get(SOURCE_KEY) as { at: string | null } | undefined;
    if (source?.at && Date.parse(source.at) > sequence) throw new Error("CRM_WORK_SNAPSHOT_STALE");
    const before = store.db.prepare("SELECT work_id, task_id, summary FROM workboard_works WHERE source_key=?")
      .all(SOURCE_KEY) as Array<{ work_id: string; task_id: string; summary: string }>;
    const known = new Set(before.map(row => row.task_id));
    const open = new Set(snapshot.open.map(item => item.id));
    for (const item of snapshot.open) {
      const reason = WAIT_REASON[item.kind];
      record(item.id, "open", summaryOf(item), item.sourceAt, reason !== null);
      const workId = workKey(sessionKey(CRM_WORK_SOURCE, item.id), item.id);
      if (reason === null) {
        store.db.prepare("DELETE FROM workboard_attention WHERE work_id=?").run(workId);
        continue;
      }
      store.db.prepare(`INSERT INTO workboard_attention(
        work_id, sequence, last_progress_received_at, attempt_execution, action_delivery,
        wait_kind, wait_reason, wait_started_at, deadline_at, impact, decision_valid)
        VALUES(?, ?, ?, 'waiting', 'none', 'user_decision', ?, ?, ?, NULL, 1)
        ON CONFLICT(work_id) DO UPDATE SET sequence=excluded.sequence,
          last_progress_received_at=excluded.last_progress_received_at, wait_reason=excluded.wait_reason,
          deadline_at=excluded.deadline_at`).run(workId, sequence, snapshot.observedAt, reason, item.sourceAt, item.due);
    }
    const gone = before.filter(row => !open.has(row.task_id));
    for (const row of gone) {
      record(row.task_id, "close", row.summary, snapshot.observedAt, false);
      store.db.prepare("DELETE FROM workboard_attention WHERE work_id=?").run(row.work_id);
      store.db.prepare("DELETE FROM workboard_purpose_bindings WHERE work_id=?").run(row.work_id);
      store.db.prepare("DELETE FROM workboard_works WHERE work_id=?").run(row.work_id);
    }
    store.db.prepare("INSERT OR IGNORE INTO workboard_sources(source_key) VALUES(?)").run(SOURCE_KEY);
    store.db.prepare("UPDATE workboard_sources SET warning=NULL, last_successful_observation=? WHERE source_key=?")
      .run(snapshot.observedAt, SOURCE_KEY);
    return { source: SOURCE_KEY, open: open.size, opened: snapshot.open.filter(item => !known.has(item.id)).length, closed: gone.length };
  })();
}
