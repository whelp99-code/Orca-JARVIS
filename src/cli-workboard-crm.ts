import { readFileSync } from "node:fs";
import { JarvisError } from "./db.js";
import type { CliCommandContext } from "./cli-command-context.js";
import { projectCrmWork, type CrmWorkSnapshot } from "./workboard/adapters/crm-work.js";
import { WorkboardStore } from "./workboard/store.js";

function snapshotFrom(path: string): CrmWorkSnapshot {
  let value: { schema?: unknown; observedAt?: unknown; open?: unknown } | null;
  try { value = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new JarvisError("CRM_WORK_SNAPSHOT_INVALID"); }
  if (value?.schema !== 1) throw new JarvisError("CRM_WORK_SNAPSHOT_INVALID");
  return { observedAt: value.observedAt as string, open: value.open as CrmWorkSnapshot["open"] };
}

/** `workboard ingest-crm FILE --db PATH` — collector ingest, not a dashboard write route. */
export async function tryExecuteWorkboardCrm(context: CliCommandContext): Promise<Record<string, unknown> | undefined> {
  if (context.command !== "workboard" || context.subcommand !== "ingest-crm") return undefined;
  if (!context.argument || !context.values.db || context.positionals.length !== 3) throw new JarvisError("CRM_WORK_SNAPSHOT_INVALID");
  try {
    const result = projectCrmWork(new WorkboardStore(context.db.db), snapshotFrom(context.argument));
    return { ok: true, command: "workboard.ingest-crm", ...result };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("CRM_WORK_")) throw new JarvisError(error.message);
    throw error;
  }
}
