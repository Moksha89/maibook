import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let status = "CONNECTED";
let cloud: object | null = null;
vi.mock("@/lib/services/whatsapp-providers", () => ({
  linkedDeviceProvider: () => ({ id: "BAILEYS", connection: async () => ({ provider: "baileys", status }) }),
  cloudProvider: () => cloud,
}));

import { agentFileBaseName, agentReportFileName, longDateKolkata, pageOneIndexes, readyProvider } from "./agent-report-send";

describe("agent report provider choice", () => {
  it("a CONNECTED Web session wins even when WHATSAPP_PROVIDER is unset (cloud default) and with no Cloud config", async () => {
    delete process.env.WHATSAPP_PROVIDER; status = "CONNECTED"; cloud = null;
    const { provider, state } = await readyProvider();
    expect([provider?.id, state]).toEqual(["BAILEYS", "Connected"]);
  });
  it("a CONNECTED Web session is preferred over a configured Cloud API too", async () => {
    process.env.WHATSAPP_PROVIDER = "cloud"; status = "CONNECTED"; cloud = { id: "CLOUD" };
    expect((await readyProvider()).provider?.id).toBe("BAILEYS");
  });
  it("Web not connected + nothing else: explains the Web state, never 'Cloud API not configured'", async () => {
    delete process.env.WHATSAPP_PROVIDER; cloud = null;
    for (const [value, text] of [["QR_READY", "WhatsApp not linked"], ["UNREACHABLE", "WhatsApp service offline"], ["DISABLED", "WhatsApp delivery is off"]]) {
      status = value;
      expect(await readyProvider()).toEqual({ provider: null, state: text });
    }
  });
});

describe("entries card page 1", () => {
  it("is the newest 20 rows, newest first", () => {
    expect(pageOneIndexes(45)).toEqual(Array.from({ length: 20 }, (_, index) => 44 - index));
    expect(pageOneIndexes(3)).toEqual([2, 1, 0]);
    expect(pageOneIndexes(20)).toHaveLength(20);
    expect(pageOneIndexes(0)).toEqual([]);
  });
});

describe("file name for files sent from the icon pop-up", () => {
  it("is the agent's name, spaces kept", () => {
    expect(`${agentFileBaseName("Prasanna H")}.pdf`).toBe("Prasanna H.pdf");
    expect(`${agentFileBaseName("  Prasanna   H ")}.csv`).toBe("Prasanna H.csv");
  });
  it("removes characters that are not safe in file names", () => {
    expect(agentFileBaseName('Ra/vi: "K"*?<>|\\ Rao')).toBe("Ravi K Rao");
    expect(agentFileBaseName("..Ravi\u0000\n K..")).toBe("Ravi K");
  });
  it("falls back to 'report' when nothing is left", () => {
    expect(agentFileBaseName("")).toBe("report");
    expect(agentFileBaseName(null)).toBe("report");
    expect(agentFileBaseName(' /\\:*?"<>| ')).toBe("report");
    expect(agentFileBaseName("...")).toBe("report");
  });
});

describe("report file name = agent name + date (Asia/Kolkata)", () => {
  const at = (iso: string) => new Date(iso);
  it("long date: full month, ordinal day, comma, 4-digit year", () => {
    expect(longDateKolkata(at("2026-12-03T05:00:00Z"))).toBe("December 3rd, 2026");
    expect(longDateKolkata(at("2026-12-01T05:00:00Z"))).toBe("December 1st, 2026");
    expect(longDateKolkata(at("2026-12-02T05:00:00Z"))).toBe("December 2nd, 2026");
    expect(longDateKolkata(at("2026-12-04T05:00:00Z"))).toBe("December 4th, 2026");
    expect([11, 12, 13].map((day) => longDateKolkata(at(`2026-11-${day}T05:00:00Z`)))).toEqual(["November 11th, 2026", "November 12th, 2026", "November 13th, 2026"]);
    expect([21, 22, 23, 30].map((day) => longDateKolkata(at(`2026-11-${day}T05:00:00Z`)))).toEqual(["November 21st, 2026", "November 22nd, 2026", "November 23rd, 2026", "November 30th, 2026"]);
  });
  it("uses the Kolkata day, not UTC's", () => {
    expect(longDateKolkata(at("2026-12-02T19:00:00Z"))).toBe("December 3rd, 2026"); // 00:30 IST on the 3rd
    expect(longDateKolkata(at("2026-12-03T18:29:00Z"))).toBe("December 3rd, 2026"); // 23:59 IST
    expect(longDateKolkata(at("2026-12-03T18:31:00Z"))).toBe("December 4th, 2026");
  });
  it("name + date + extension, unsafe characters removed, 'report' fallback", () => {
    const now = at("2026-12-03T05:00:00Z");
    for (const ext of ["pdf", "csv", "png"]) expect(agentReportFileName("Prasanna H", ext, now)).toBe(`Prasanna H December 3rd, 2026.${ext}`);
    expect(agentReportFileName('Ra/vi: "K"', "pdf", now)).toBe("Ravi K December 3rd, 2026.pdf");
    expect(agentReportFileName("", "csv", now)).toBe("report December 3rd, 2026.csv");
    expect(agentReportFileName(" /:*? ", "png", now)).toBe("report December 3rd, 2026.png");
  });
});
