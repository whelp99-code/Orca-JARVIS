# Company map in the workboard

Use the existing Workboard page to filter observed tasks by company area and open a task's owner, evidence, predecessors and successors. Each task counts once in the observed total and once in each explicitly linked area. The map links to the existing approvals page.

## Import company links

The workboard collector can import an evidence-backed JSON document into a migrated workboard database.

```sh
jarvis workboard import-company-map FILE --db PATH
```

Set `schema_version` to `1` and use a positive integer `revision`. Include all four arrays in every revision.

| Field | Fields in each entry |
| --- | --- |
| `areas` | `area_id`, `name`, `evidence_ref` |
| `memberships` | `work_id`, `area_id`, `evidence_ref` |
| `owners` | `work_id`, `owner_id`, `name`, `evidence_ref` |
| `dependencies` | `predecessor_id`, `successor_id`, `evidence_ref` |

Use exact work IDs from the workboard evidence and reference the source record that establishes each fact. Omit any membership, owner or dependency that lacks evidence. A successful revision replaces the entire map. The importer accepts an identical retry and rejects duplicate entries, unknown task or area references, and conflicting or older revisions.

## Capture the AM and PM comparison

Run the capture from the collector after workboard observations have been ingested.

```sh
jarvis workboard capture-company-observation am --db PATH
jarvis workboard capture-company-observation pm --db PATH
```

AM accepts observations from 09:00 through 11:59 KST and PM from 18:00 through 23:59 KST, up to the capture instant. Each phase retains its first successful capture for that KST date. A retry with the same observation data returns the same count. Conflicting data leaves the capture intact. A source warning or absence can leave tasks incomparable, and only a verified PM observation of the same work from the same source generation can record a resolution. The comparison covers observed tasks. The existing source coverage section reports limits on the inventory.
