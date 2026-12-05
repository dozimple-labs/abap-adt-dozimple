import { describe, expect, it } from "vitest";
import { z } from "zod";
import runUnitTests, { SAFE_TEST_FLAGS } from "../src/tools/core/run_unit_tests.js";

/**
 * run_unit_tests tenía object_type="CLAS" por defecto: run_unit_tests(object_name="ZRFC_AAP") fallaba con
 * «No existe CLAS ZRFC_AAP» siendo un grupo de funciones. Sin tipo se resuelve por nombre; con tipo, igual que antes.
 */
const OBJS: Record<string, { type: string; uri: string }> = {
  ZDEMO_FG: { type: "FUGR/F", uri: "/sap/bc/adt/functions/groups/zdemo_fg" },
  ZDEMO_PROG: { type: "PROG/P", uri: "/sap/bc/adt/programs/programs/zdemo_prog" },
  ZCL_DEMO: { type: "CLAS/OC", uri: "/sap/bc/adt/oo/classes/zcl_demo" },
};

function fakeClient() {
  const ran: { uri: string; flags: unknown }[] = [];
  const c = {
    ran,
    searchObject: async (name: string, type?: string) => {
      const o = OBJS[name];
      if (!o || (type && !o.type.startsWith(type))) return [];
      return [{ "adtcore:name": name, "adtcore:type": o.type, "adtcore:uri": o.uri, "adtcore:packageName": "$TMP" }];
    },
    unitTestRun: async (uri: string, flags: unknown) => {
      ran.push({ uri, flags });
      return uri.endsWith("zcl_demo")
        ? [{ "adtcore:name": "LTCL_DEMO", alerts: [], testmethods: [{ "adtcore:name": "OK", alerts: [], executionTime: 0.1 }] }]
        : [];
    },
  };
  return c;
}
const ctx = (c: unknown) => ({ sap: { adt: async () => c } }) as any;

describe("run_unit_tests acepta grupos de funciones y programas", () => {
  it("el esquema ya no fija CLAS por defecto", () => {
    expect(z.object(runUnitTests.input).parse({ object_name: "ZDEMO_FG" }).object_type).toBeUndefined();
  });

  it("sin object_type resuelve un grupo de funciones por nombre", async () => {
    const c = fakeClient();
    const r = (await runUnitTests.run({ object_name: "ZDEMO_FG" }, ctx(c))) as any;
    expect(c.ran[0].uri).toBe(OBJS.ZDEMO_FG.uri);
    expect(r.text).toMatch(/ZDEMO_FG: no se encontraron clases de test/);
    expect(r.text).not.toMatch(/No existe CLAS/);
  });

  it("sin object_type resuelve un programa por nombre", async () => {
    const c = fakeClient();
    await runUnitTests.run({ object_name: "ZDEMO_PROG" }, ctx(c));
    expect(c.ran[0].uri).toBe(OBJS.ZDEMO_PROG.uri);
  });

  it("con object_type explícito se comporta igual que antes y mantiene los flags seguros", async () => {
    const c = fakeClient();
    const r = (await runUnitTests.run({ object_name: "ZCL_DEMO", object_type: "CLAS" }, ctx(c))) as any;
    expect(r.text).toMatch(/1 verdes, 0 rojos/);
    expect(c.ran[0].flags).toEqual(SAFE_TEST_FLAGS);
  });
});
