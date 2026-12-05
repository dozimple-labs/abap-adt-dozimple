import { describe, expect, it, vi } from "vitest";

/**
 * run_atc sin variant usa la variante del sistema (en ECC suele ser CHECKMAN_SECURITY): la salida debe avisar que
 * para S/4HANA o para cuadrar con un informe hay que pasar la variante explícita. Con variant no hay aviso.
 */
vi.mock("../src/core/atc.js", async (orig) => {
  const real = await orig<typeof import("../src/core/atc.js")>();
  return {
    ...real,
    defaultVariant: async () => "CHECKMAN_SECURITY",
    runAtc: async (_c: unknown, uri: string, variant: string, _m: number) => ({
      variant,
      scope: String(uri),
      at: new Date().toISOString(),
      findings: uri.endsWith("zvacio") ? [] : [{ n: 1, objectName: "ZDEMO", objectType: "PROG/P", objectUri: uri, sourceUri: uri, line: 1,
        column: 0, priority: 2, checkTitle: "Check", messageTitle: "Hallazgo", exempted: false }],
    }),
  };
});

const { default: runAtcTool } = await import("../src/tools/core/run_atc.js");

const client = {
  searchObject: async (name: string) => [
    { "adtcore:name": name, "adtcore:type": "PROG/P", "adtcore:uri": `/sap/bc/adt/programs/programs/${name.toLowerCase()}`, "adtcore:packageName": "$TMP" },
  ],
  objectStructure: async () => ({ metaData: { "adtcore:changedAt": 1000 } }),
};
let n = 0;
const ctx = () => ({ sap: { adt: async () => client, query: async () => ({ values: [] }) }, system: { id: `NOTE_${++n}` } }) as any;
const base = { max_findings: 200, include_exempted: false, refresh: false };
const NOTE = /variante por defecto del sistema.*S\/4HANA.*S4HANA_READINESS_/;

describe("run_atc avisa cuando usa la variante por defecto del sistema", () => {
  it("sin variant, con hallazgos: nombra la variante y avisa", async () => {
    const out = String(await runAtcTool.run({ object_name: "ZDEMO", ...base }, ctx()));
    expect(out).toMatch(/variante CHECKMAN_SECURITY/);
    expect(out).toMatch(NOTE);
  });

  it("sin variant y sin hallazgos: también avisa", async () => {
    const out = String(await runAtcTool.run({ object_name: "ZVACIO", ...base }, ctx()));
    expect(out).toMatch(/no hay hallazgos/);
    expect(out).toMatch(NOTE);
  });

  it("con variant explícita no hay aviso, aunque sea la misma del sistema", async () => {
    const out = String(await runAtcTool.run({ object_name: "ZDEMO", variant: "CHECKMAN_SECURITY", ...base }, ctx()));
    expect(out).toMatch(/variante CHECKMAN_SECURITY/);
    expect(out).not.toMatch(/variante por defecto/);
  });
});
