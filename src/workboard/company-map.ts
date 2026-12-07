import type Database from "better-sqlite3";
import { z } from "zod";

const label = z.string().trim().min(1).max(256).refine(value => !["\0", "\r", "\n"].some(char => value.includes(char)));
const workId = z.string().min(1).max(4096);
const evidence = z.object({ evidence_ref: label }).strict();
const area = evidence.extend({ area_id: label, name: label });
const membership = evidence.extend({ work_id: workId, area_id: label });
const owner = evidence.extend({ work_id: workId, owner_id: label, name: label });
const dependency = evidence.extend({ predecessor_id: workId, successor_id: workId });

const companyMap = z.object({
  schema_version: z.literal(1),
  revision: z.number().int().positive(),
  areas: z.array(area).max(500),
  memberships: z.array(membership).max(5000),
  owners: z.array(owner).max(5000),
  dependencies: z.array(dependency).max(5000),
}).strict();

type CompanyMap = z.infer<typeof companyMap>;

export type CompanyWorkLink = {
  area_ids: string[];
  owner: z.infer<typeof owner> | null;
  memberships: z.infer<typeof membership>[];
  dependencies: z.infer<typeof dependency>[];
};
export type WorkboardCompanyMap = {
  areas: (z.infer<typeof area> & { observed_work_count: number })[];
  links: Record<string, CompanyWorkLink>;
  observed_work_count: number;
  unlinked_work_count: number;
};

function unique<T>(rows: T[], key: (row: T) => string): Set<string> {
  const keys = new Set(rows.map(key));
  if (keys.size !== rows.length) throw new Error("WORKBOARD_COMPANY_MAP_DUPLICATE");
  return keys;
}

/** Single collector writer. The document replaces the preceding grounded map in one transaction. */
export function importCompanyMap(db: Database.Database, input: unknown): number {
  const parsed = companyMap.safeParse(input);
  if (!parsed.success) throw new Error("WORKBOARD_COMPANY_MAP_INVALID");
  const map = parsed.data;
  const areas = unique(map.areas, row => row.area_id);
  unique(map.memberships, row => JSON.stringify([row.work_id, row.area_id]));
  unique(map.owners, row => row.work_id);
  unique(map.dependencies, row => JSON.stringify([row.predecessor_id, row.successor_id]));
  return db.transaction(() => {
    const stored = db.prepare("SELECT revision, document_json FROM workboard_company_map WHERE singleton=1")
      .get() as { revision: number; document_json: string } | undefined;
    const document = JSON.stringify(map);
    if (stored && stored.revision >= map.revision) {
      if (stored.document_json === document) return map.revision;
      throw new Error("WORKBOARD_COMPANY_MAP_REVISION_CONFLICT");
    }
    const known = db.prepare("SELECT 1 FROM workboard_works WHERE work_id=?");
    if (map.memberships.some(row => !areas.has(row.area_id) || !known.get(row.work_id))
      || map.owners.some(row => !known.get(row.work_id))
      || map.dependencies.some(row => row.predecessor_id === row.successor_id ||
        !known.get(row.predecessor_id) || !known.get(row.successor_id))) {
      throw new Error("WORKBOARD_COMPANY_MAP_UNLINKED_REFERENCE");
    }
    db.prepare(`INSERT INTO workboard_company_map VALUES (1, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision, document_json=excluded.document_json`)
      .run(map.revision, document);
    return map.revision;
  }).immediate();
}

export function readCompanyMap(db: Database.Database, workIds: readonly string[]): WorkboardCompanyMap {
  const stored = db.prepare("SELECT document_json FROM workboard_company_map WHERE singleton=1")
    .get() as { document_json: string } | undefined;
  const map = stored ? JSON.parse(stored.document_json) as CompanyMap : undefined;
  const links = new Map<string, CompanyWorkLink>(workIds.map(id => [id, {
    area_ids: [], owner: null, memberships: [], dependencies: [],
  }]));
  const counts = new Map<string, number>();
  for (const row of map?.memberships ?? []) {
    const link = links.get(row.work_id);
    if (!link) continue;
    link.area_ids.push(row.area_id);
    link.memberships.push(row);
    counts.set(row.area_id, (counts.get(row.area_id) ?? 0) + 1);
  }
  for (const row of map?.owners ?? []) {
    const link = links.get(row.work_id);
    if (link) link.owner = row;
  }
  for (const row of map?.dependencies ?? []) {
    links.get(row.predecessor_id)?.dependencies.push(row);
    links.get(row.successor_id)?.dependencies.push(row);
  }
  return {
    areas: (map?.areas ?? []).map(row => ({ ...row, observed_work_count: counts.get(row.area_id) ?? 0 })),
    links: Object.fromEntries(links),
    observed_work_count: links.size,
    unlinked_work_count: [...links.values()].filter(link => link.area_ids.length === 0).length,
  };
}
