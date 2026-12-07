import { readFileSync, statSync } from "node:fs";
import { JarvisError } from "./jarvis-error.js";
import { type CliCommandContext, commandNow } from "./cli-command-context.js";
import { captureCompanyObservation } from "./workboard/company-delta.js";
import { importCompanyMap } from "./workboard/company-map.js";

export function tryExecuteWorkboardCompany(context: CliCommandContext): Record<string, unknown> | undefined {
  const { command, subcommand, argument, values, positionals, db } = context;
  if (command !== "workboard" || (subcommand !== "import-company-map" && subcommand !== "capture-company-observation")) return;
  if (!values.db || !argument || positionals.length !== 3) throw new JarvisError("WORKBOARD_COMPANY_ARGUMENT_INVALID");
  try {
    if (subcommand === "import-company-map") {
      const stat = statSync(argument);
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new JarvisError("WORKBOARD_COMPANY_MAP_INVALID");
      const input: unknown = JSON.parse(readFileSync(argument, "utf8"));
      return { ok: true, command: "workboard.import-company-map", revision: importCompanyMap(db.db, input) };
    }
    if (argument !== "am" && argument !== "pm") throw new JarvisError("WORKBOARD_COMPANY_ARGUMENT_INVALID");
    const observed_work_count = captureCompanyObservation(db.db, argument, commandNow(context));
    return { ok: true, command: "workboard.capture-company-observation", observed_work_count };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("WORKBOARD_COMPANY_")) throw new JarvisError(error.message);
    throw new JarvisError("WORKBOARD_COMPANY_COLLECT_FAILED");
  }
}
