import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const phases = [
  { phase: "am", clock: "*-*-* 09:45:00 Asia/Seoul" },
  { phase: "pm", clock: "*-*-* 18:45:00 Asia/Seoul" },
] as const;

describe("company-map capture timers", () => {
  it.each(phases)("pins a persistent $phase capture inside the KST window", ({ phase, clock }) => {
    const timer = readFileSync(`deploy/jm-jarvis-company-capture-${phase}.timer`, "utf8");
    const service = readFileSync(`deploy/jm-jarvis-company-capture-${phase}.service`, "utf8");
    expect(timer).toContain(`OnCalendar=${clock}`);
    expect(timer).toContain("Persistent=true");
    expect(timer).toContain("AccuracySec=1s");
    expect(timer).toContain("RandomizedDelaySec=0");
    expect(timer).toContain("WantedBy=timers.target");
    expect(timer).toContain(`Unit=jm-jarvis-company-capture-${phase}.service`);
    expect(service).toContain("Type=oneshot");
    expect(service).toContain(`workboard capture-company-observation ${phase} --db `);
    expect(service).toContain("/home/jm/.local/state/orca-jarvis/authority/current/dist/src/cli.js");
    expect(service).not.toMatch(/password|token|secret/i);
  });
});
