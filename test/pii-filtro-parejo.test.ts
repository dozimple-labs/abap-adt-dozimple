import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/core/config.js";
import { assertPiiOnlySelected, guardedQuery, MASK, readPreview } from "../src/core/datapolicy.js";
import { grantElevation, revokeElevation } from "../src/core/elevation.js";
import { countSql } from "../src/tools/core/count_rows.js";
import { buildSql } from "../src/tools/core/table_contents.js";

const base = { url: "https://sap.example:44300", client: "100", user: "DEMO_USER" };
const [DEV, PRD, QAS, OWN] = parseConfig({
  systems: [
    { ...base, id: "DEV", role: "DEV" },
    { ...base, id: "PRD", role: "PRD" },
    { ...base, id: "QAS", role: "QAS", dataClass: "masked" },
    { ...base, id: "OWN", role: "PRD", piiColumns: ["ZZ_OWNER"] },
  ],
}).systems;

/** Conexión simulada que anota las consultas de datos (no las de vistas/CDS). */
function fakeSap(columns: string[], values: Record<string, unknown>[] = [{}]) {
  const data: string[] = [];
  const sap = {
    query: async (sql: string) => {
      if (/dd26s|ddldependency/i.test(sql)) return { columns: [], values: [] };
      data.push(sql);
      return { columns: columns.map((name) => ({ name })), values: values.map((v) => ({ ...v })) };
    },
    adt: async () => ({}),
  } as any;
  return { sap, data };
}

const BLOCKED = [
  "SELECT vbeln FROM vbak WHERE ernam = 'X'",
  "SELECT vbeln, ernam FROM vbak WHERE ernam = 'X'",
  "SELECT * FROM vbak WHERE ernam = 'X'",
  "select vbeln, ERNAM from vbak where Ernam like 'A%'",
  "SELECT a~vbeln, a~ernam FROM vbak AS a WHERE a~ernam IN ( 'X', 'Y' )",
  "SELECT ernam FROM vbak WHERE ernam BETWEEN 'A' AND 'B'",
  "SELECT ernam, COUNT( * ) AS n FROM vbak GROUP BY ernam",
  "SELECT ernam FROM vbak GROUP BY ernam HAVING ernam = 'X'",
  "SELECT vbeln, ernam FROM vbak ORDER BY ernam",
  "SELECT ernam FROM vbak WHERE vbeln IN ( SELECT vbeln FROM vbak WHERE ernam = 'X' )",
  "WITH +t AS ( SELECT vbeln FROM vbak WHERE ernam = 'X' ) SELECT ernam FROM +t",
  "SELECT a~vbeln FROM vbak AS a INNER JOIN vbap AS b ON a~ernam = b~ernam",
  "SELECT a~ernam FROM vbak AS a INNER JOIN vbap AS b ON a~ernam = b~ernam",
  "SELECT vbeln AS ernam FROM vbak",
  "SELECT name1 AS kunnr, kunnr AS name1 FROM kna1",
  "SELECT name1, substring( name1, 1, 3 ) AS x FROM kna1",
  "SELECT ernam, CASE WHEN ernam LIKE 'A%' THEN 1 ELSE 0 END AS f FROM vbak",
  "SELECT name1 AS n FROM kna1",
  "SELECT DISTINCT ernam FROM vbak",
  // Conservador: dentro de un CTE no es la lista del SELECT principal.
  "WITH +t AS ( SELECT vbeln, ernam FROM vbak ) SELECT vbeln FROM +t",
  "SELECT vbeln FROM vbak UNION SELECT ernam FROM vbak",
  "SELECT FROM vbak FIELDS vbeln, ernam WHERE ernam = 'X'",
  "SELECT vbeln FROM vbak WHERE uname = 'X'",
  "SELECT vbeln FROM vbak WHERE zz_ernam = 'X'",
  "SELECT vbeln FROM vbak WHERE ange_user = 'X'",
  "WITH +c AS ( SELECT * FROM vbak ) SELECT vbeln, ernam FROM +c WHERE +c~ernam = 'X'",
  "WITH +c AS ( SELECT * FROM vbak ) SELECT * FROM +c WHERE +c~ernam = 'X'",
  "SELECT ernam FROM vbak WHERE vbeln = '1' UNION DISTINCT SELECT 'JDOE' FROM t000",
  "SELECT ernam FROM vbak WHERE vbeln = '1' UNION ALL SELECT 'JDOE' FROM t000",
  "SELECT vbeln, ernam FROM vbak WHERE vbeln = '1' INTERSECT SELECT vbeln, 'JDOE' FROM vbak",
  "SELECT vbeln, ernam FROM vbak EXCEPT SELECT vbeln, 'JDOE' FROM vbak",
  "SELECT vbeln, ernam FROM vbak ORDER BY ernam.",
  "SELECT vbeln, ernam FROM vbak WHERE vbeln = '1' AND ernam. = 'X'",
  "SELECT vbeln FROM vbak WHERE ernam.x = 'X'",
  // Oráculo por deduplicación sin nombrar la columna personal (UNION/INTERSECT/EXCEPT con «*»).
  "SELECT * FROM vbak WHERE vbeln = '1' UNION DISTINCT SELECT '100', '1', 'JDOE' FROM t000",
  "SELECT * FROM vbak WHERE vbeln = '1' INTERSECT SELECT '100', '1', 'JDOE' FROM t000",
  "SELECT * FROM vbak WHERE vbeln = '1' EXCEPT SELECT '100', '1', 'JDOE' FROM t000",
  "SELECT FROM vbak FIELDS * WHERE vbeln = '1' UNION SELECT FROM t000 FIELDS '100', '1', 'JDOE'",
  "SELECT a~* FROM vbak AS a WHERE a~vbeln = '1' UNION SELECT '100', '1', 'JDOE' FROM t000",
  "WITH +c AS ( SELECT * FROM vbak WHERE vbeln = '1' UNION SELECT '100', '1', 'JDOE' FROM t000 ) SELECT * FROM +c",
  "SELECT COUNT( * ) FROM vbak UNION SELECT COUNT( * ) FROM vbap",
];

const ALLOWED = [
  "SELECT ernam FROM vbak WHERE vbeln = '1'",
  "SELECT * FROM vbak WHERE vbeln = '1'",
  "SELECT kunnr, name1, stcd1 FROM kna1",
  "SELECT a~vbeln, a~ernam FROM vbak AS a INNER JOIN vbap AS b ON a~vbeln = b~vbeln",
  "SELECT vbeln FROM vbak WHERE bstnk = 'ERNAM'",
  "SELECT SINGLE vbeln, ernam FROM vbak WHERE vbeln = '1'",
  "SELECT FROM vbak FIELDS vbeln, ernam WHERE vbeln = '1'",
  "SELECT demo_uname~id FROM zdemo_user AS demo_uname WHERE demo_uname~id = '1'",
  "SELECT vbeln FROM vbak UNION SELECT vbeln FROM vbap",
  "SELECT COUNT( * ) FROM vbak",
];

describe("columnas personales: bloqueo parejo antes de consultar", () => {
  afterEach(() => {
    revokeElevation("PRD", "PERSONAS_NEGOCIO");
  });

  it.each(BLOCKED)("prod y masked bloquean: %s", (q) => {
    expect(() => assertPiiOnlySelected("prod", q)).toThrow(/columna simple/);
    expect(() => assertPiiOnlySelected("masked", q)).toThrow(/columna simple/);
  });

  it.each(ALLOWED)("prod permite: %s", (q) => {
    expect(() => assertPiiOnlySelected("prod", q)).not.toThrow();
  });

  it("en test no se bloquea nada", () => {
    for (const q of BLOCKED) expect(() => assertPiiOnlySelected("test", q)).not.toThrow();
  });

  it("columnas personales propias del sistema", () => {
    expect(() => assertPiiOnlySelected("prod", "SELECT id, zz_owner FROM zt WHERE zz_owner = 'x'", ["ZZ_OWNER"])).toThrow(/ZZ_OWNER/);
    expect(() => assertPiiOnlySelected("prod", "SELECT id, zz_owner FROM zt WHERE id = '1'", ["ZZ_OWNER"])).not.toThrow();
  });

  it("guardedQuery rechaza sin llegar a SAP (prod, masked y piiColumns)", async () => {
    for (const [sys, q] of [
      [PRD, "SELECT vbeln, ernam FROM vbak WHERE ernam = 'X'"],
      [PRD, "SELECT * FROM vbak WHERE ernam = 'X'"],
      [QAS, "SELECT ernam, COUNT( * ) AS n FROM vbak GROUP BY ernam"],
      [OWN, "SELECT id, zz_owner FROM zt WHERE zz_owner = 'x'"],
      [PRD, "WITH +c AS ( SELECT * FROM vbak ) SELECT vbeln, ernam FROM +c WHERE +c~ernam = 'X'"],
      [PRD, "SELECT vbeln, ernam FROM vbak ORDER BY ernam.."],
      [PRD, "SELECT ernam FROM vbak WHERE vbeln = '1' UNION DISTINCT SELECT 'JDOE' FROM t000"],
      [QAS, "SELECT * FROM vbak WHERE vbeln = '1' UNION DISTINCT SELECT '100', '1', 'JDOE' FROM t000"],
    ] as const) {
      const { sap, data } = fakeSap(["VBELN", "ERNAM"]);
      await expect(guardedQuery(sap, sys, q, 10)).rejects.toThrow(/columna simple/);
      expect(data).toEqual([]);
    }
  });

  it("lo permitido se sigue enmascarando, también con SELECT *", async () => {
    const { sap } = fakeSap(["VBELN", "ERNAM"], [{ VBELN: "1", ERNAM: "DEMO_USER" }]);
    const r = await guardedQuery(sap, PRD, "SELECT * FROM vbak WHERE vbeln = '1'", 10);
    expect(r.values[0]).toEqual({ VBELN: "1", ERNAM: MASK });
  });

  it("en DEV y con PERSONAS_NEGOCIO elevada pasa en claro", async () => {
    const q = "SELECT vbeln, ernam FROM vbak WHERE ernam = 'X'";
    const dev = await guardedQuery(fakeSap(["VBELN", "ERNAM"], [{ VBELN: "1", ERNAM: "DEMO_USER" }]).sap, DEV, q, 10);
    expect(dev.values[0].ERNAM).toBe("DEMO_USER");
    grantElevation({ system: "PRD", category: "PERSONAS_NEGOCIO", reason: "r", until: Date.now() + 60_000, grantedBy: "U" });
    const prd = await guardedQuery(fakeSap(["VBELN", "ERNAM"], [{ VBELN: "1", ERNAM: "DEMO_USER" }]).sap, PRD, q, 10);
    expect(prd.values[0].ERNAM).toBe("DEMO_USER");
    expect(prd.notes.join(" ")).toMatch(/PERSONAS_NEGOCIO/);
    expect(() => readPreview(PRD, q, 10)).not.toThrow();
  });

  it("la vista previa ya rechaza, sin emitir confirmación", () => {
    expect(() => readPreview(PRD, "SELECT vbeln, ernam FROM vbak WHERE ernam = 'X'", 10)).toThrow(/columna simple/);
    expect(readPreview(PRD, "SELECT vbeln, ernam FROM vbak WHERE vbeln = '1'", 10)).toMatch(/VBAK/);
  });

  it("count_rows y table_contents quedan cubiertos", () => {
    const bad = [
      countSql("VBAK", undefined, "ernam"),
      countSql("VBAK", "ernam = 'X'"),
      buildSql({ table: "VBAK", where: "ernam = 'X'" }),
      buildSql({ table: "VBAK", order_by: "ernam" }),
      buildSql({ table: "VBAK", columns: ["ERNAM"], where: "ernam = 'X'" }),
    ];
    for (const q of bad) expect(() => assertPiiOnlySelected("prod", q), q).toThrow(/columna simple/);
    const ok = [
      countSql("VBAK", "erdat > '20260101'"),
      countSql("VBAK", undefined, "vkorg"),
      buildSql({ table: "VBAK", columns: ["VBELN", "ERNAM"], where: "vbeln = '1'" }),
    ];
    for (const q of ok) expect(() => assertPiiOnlySelected("prod", q), q).not.toThrow();
  });
});
