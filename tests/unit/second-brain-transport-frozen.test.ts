import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createSecondBrainTransport, normalizeSecondBrainToolSchemas } from "../../src/second-brain-transport.js";
import { cleanupFixtures, fixture, options } from "../fixtures/second-brain-transport-harness.js";

const contract: unknown = JSON.parse(readFileSync("contracts/second-brain-mcp-v1.json", "utf8"));
const transports: Array<{ close(): Promise<void> }> = [];
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
afterEach(async () => { await Promise.allSettled(transports.splice(0).map(item => item.close())); cleanupFixtures(); });

function canonicalTools(): Array<Record<string, unknown>> {
  if (!isRecord(contract) || !isRecord(contract.tools)) return [];
  return Object.entries(contract.tools).flatMap(([name, value]) => isRecord(value) ? [{ name, inputSchema: structuredClone(value.arguments) }] : []);
}
function writeOutputSchema(): unknown {
  if (!isRecord(contract) || !isRecord(contract.tools) || !isRecord(contract.tools.sb_write_request)) return undefined;
  return contract.tools.sb_write_request.output_schema;
}
const PRODUCER_OUTPUTS: Readonly<Record<string, unknown>> = {
  sb_search: { additionalProperties: true, type: "object" },
  sb_read_page: { additionalProperties: true, type: "object" },
  sb_recent_changes: { additionalProperties: true, type: "object" },
  sb_open_conflicts: { additionalProperties: true, type: "object" },
  sb_remember: { additionalProperties: { type: "string" }, type: "object" },
  sb_generation_status: { additionalProperties: true, type: "object" },
  sb_request_status: { additionalProperties: true, type: "object" },
  sb_resolve_memory_target: { additionalProperties: true, type: "object" },
  sb_write_request: writeOutputSchema(),
};
function producerTools(): Array<Record<string, unknown>> { return canonicalTools().map(tool => ({ ...tool, description: "bounded metadata", outputSchema: structuredClone(PRODUCER_OUTPUTS[String(tool.name)]) })); }

describe("frozen Second Brain boundary", () => {
  const capturedRememberRequestId = {
    anyOf: [{ type: "string" }, { type: "null" }], default: null, title: "Request Id",
  };
  function rememberTools(): Array<Record<string, unknown>> { return canonicalTools(); }

  it("accepts the captured optional nullable-string remember request_id", () => {
    const tools = rememberTools();
    const remember = tools.find(tool => tool.name === "sb_remember");
    if (!isRecord(remember) || !isRecord(remember.inputSchema) || !isRecord(remember.inputSchema.properties)) {
      expect.fail("sb_remember input schema");
    }
    remember.inputSchema.properties.request_id = structuredClone(capturedRememberRequestId);
    expect(normalizeSecondBrainToolSchemas(tools, contract)).toBe(true);
  });

  it("rejects remember request_id of the wrong type", () => {
    const tools = rememberTools();
    const remember = tools.find(tool => tool.name === "sb_remember");
    if (!isRecord(remember) || !isRecord(remember.inputSchema) || !isRecord(remember.inputSchema.properties)) {
      expect.fail("sb_remember input schema");
    }
    remember.inputSchema.properties.request_id = { type: "integer" };
    expect(normalizeSecondBrainToolSchemas(tools, contract)).toBe(false);
  });

  it("rejects request_id on a tool other than sb_remember", () => {
    const tools = rememberTools();
    const search = tools.find(tool => tool.name === "sb_search");
    if (!isRecord(search) || !isRecord(search.inputSchema) || !isRecord(search.inputSchema.properties)) {
      expect.fail("sb_search input schema");
    }
    search.inputSchema.properties.request_id = structuredClone(capturedRememberRequestId);
    expect(normalizeSecondBrainToolSchemas(tools, contract)).toBe(false);
  });

  it("rejects an unrecognized optional remember field", () => {
    const tools = rememberTools();
    const remember = tools.find(tool => tool.name === "sb_remember");
    if (!isRecord(remember) || !isRecord(remember.inputSchema) || !isRecord(remember.inputSchema.properties)) {
      expect.fail("sb_remember input schema");
    }
    remember.inputSchema.properties.note = { type: "string" };
    expect(normalizeSecondBrainToolSchemas(tools, contract)).toBe(false);
  });

  it("rejects extra required remember request_id while retaining content required", () => {
    const tools = rememberTools();
    const remember = tools.find(tool => tool.name === "sb_remember");
    if (!isRecord(remember) || !isRecord(remember.inputSchema) || !isRecord(remember.inputSchema.properties)) {
      expect.fail("sb_remember input schema");
    }
    remember.inputSchema.properties.request_id = structuredClone(capturedRememberRequestId);
    remember.inputSchema.required = ["content", "request_id"];
    expect(normalizeSecondBrainToolSchemas(tools, contract)).toBe(false);
  });

  it("accepts only enumerated producer schema syntax and rejects authority drift", () => {
    const titled = canonicalTools(); if (isRecord(titled[0]?.inputSchema)) titled[0].inputSchema.title = "KnownModel"; expect(normalizeSecondBrainToolSchemas(titled, contract)).toBe(true);
    const mutations: Array<(tools: Array<Record<string, unknown>>) => void> = [
      tools => { if (isRecord(tools[0]?.inputSchema)) tools[0].inputSchema.additionalProperties = true; },
      tools => { if (isRecord(tools[0]?.inputSchema)) tools[0].inputSchema.pattern = "extra"; },
      tools => { const schema = tools.find(tool => tool.name === "sb_read_page")?.inputSchema; if (isRecord(schema) && isRecord(schema.properties) && isRecord(schema.properties.id)) schema.properties.id.minLength = 1; },
      tools => { if (tools[0]) tools[0].extra = true; }, tools => { tools[0] = structuredClone(tools[1] ?? {}); },
    ];
    for (const mutate of mutations) { const tools = canonicalTools(); mutate(tools); expect(normalizeSecondBrainToolSchemas(tools, contract)).toBe(false); }
  });

  it("freezes every producer output schema while bounding discarded description metadata", () => {
    const actual = producerTools(); expect(normalizeSecondBrainToolSchemas(actual, contract)).toBe(true); const mutations: Array<(schema: Record<string, unknown>) => void> = [schema => { schema.additionalProperties = schema.additionalProperties === true ? false : true; }, schema => { schema.required = ["drift"]; }, schema => { schema.properties = { drift: { type: "string" } }; }, schema => { schema.type = "array"; }, schema => { schema.unknown = true; }];
    for (const tool of actual) for (const mutate of mutations) { const changed = producerTools(); const target = changed.find(item => item.name === tool.name)?.outputSchema; if (isRecord(target)) mutate(target); expect(normalizeSecondBrainToolSchemas(changed, contract)).toBe(false); }
    const bounded = producerTools(); if (bounded[0]) bounded[0].description = "x".repeat(8_192); expect(normalizeSecondBrainToolSchemas(bounded, contract)).toBe(true); if (bounded[0]) bounded[0].description = "x".repeat(8_193); expect(normalizeSecondBrainToolSchemas(bounded, contract)).toBe(false);
  });

  it("accepts only bounded string title metadata at every enumerated schema level", () => {
    const valid = canonicalTools(); if (isRecord(valid[0]?.inputSchema)) valid[0].inputSchema.title = "root"; expect(normalizeSecondBrainToolSchemas(valid, contract)).toBe(true);
    const invalidRoot = canonicalTools(); if (isRecord(invalidRoot[0]?.inputSchema)) invalidRoot[0].inputSchema.title = { authority: true }; expect(normalizeSecondBrainToolSchemas(invalidRoot, contract)).toBe(false);
    const invalidProperty = canonicalTools(); const pageSchema = invalidProperty.find(tool => tool.name === "sb_read_page")?.inputSchema; if (isRecord(pageSchema) && isRecord(pageSchema.properties) && isRecord(pageSchema.properties.id)) pageSchema.properties.id.title = []; expect(normalizeSecondBrainToolSchemas(invalidProperty, contract)).toBe(false);
    const invalidOption = canonicalTools(); const rememberSchema = invalidOption.find(tool => tool.name === "sb_remember")?.inputSchema; if (isRecord(rememberSchema) && isRecord(rememberSchema.properties) && isRecord(rememberSchema.properties.title)) { delete rememberSchema.properties.title.type; rememberSchema.properties.title.anyOf = [{ type: "string", title: {} }, { type: "null" }]; } expect(normalizeSecondBrainToolSchemas(invalidOption, contract)).toBe(false);
    const oversized = canonicalTools(); if (isRecord(oversized[0]?.inputSchema)) oversized[0].inputSchema.title = "x".repeat(8_193); expect(normalizeSecondBrainToolSchemas(oversized, contract)).toBe(false);
  });

  it("enforces frozen arguments locally when producer schemas omit additionalProperties", async () => {
    const tools = canonicalTools(); for (const tool of tools) if (isRecord(tool.inputSchema)) delete tool.inputSchema.additionalProperties;
    const value = fixture({ tools }); const transport = createSecondBrainTransport(options(value)); transports.push(transport); await expect(transport.call("sb_search", { query: "ok" })).resolves.toMatchObject({ kind: "data" });
    for (const arguments_ of [{ query: "ok", unexpected: true }, { query: 1 }, {}]) await expect(transport.call("sb_search", arguments_)).rejects.toMatchObject({ code: "SECOND_BRAIN_INVALID_ARGUMENTS", disposition: "fatal" }); await expect(transport.call("sb_recent_changes", {})).resolves.toMatchObject({ kind: "data" });
  });
});
