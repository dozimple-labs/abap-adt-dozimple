import { describe, expect, it } from "vitest";
import { resolveObject } from "../src/core/objects.js";
import type { ToolDef } from "../src/core/tool.js";
import activate from "../src/tools/core/activate.js";
import writeSource from "../src/tools/core/write_source.js";
import textTools from "../src/tools/core/text_elements.js";

/**
 * Módulo de función nuevo y aún inactivo con writePackages: la búsqueda de SAP no lo devuelve, así que su paquete
 * sale del grupo (TADIR R3TR FUGR). Si ese paquete no se conoce con certeza, se sigue sin escribir.
 */
type Row = Record<string, unknown>;

function setup(tadir: Row[] | Error, area = "ZDEMO_GROUP") {
  const writes: string[] = [];
  const queries: string[] = [];
  const maxRows: Array<number | undefined> = [];
  const c = {
    searchObject: async () => [],
    runQuery: async (sql: string, rows?: number) => {
      queries.push(sql);
      if (/FROM tadir/.test(sql)) maxRows.push(rows);
      if (/FROM enlfdir/.test(sql)) return { columns: [], values: area ? [{ AREA: area }] : [] };
      if (/FROM tadir/.test(sql)) {
        if (tadir instanceof Error) throw tadir;
        return { columns: [], values: tadir };
      }
      throw new Error(`consulta inesperada: ${sql}`);
    },
    objectStructure: async () => {
      throw new Error("sin estructura");
    },
    getObjectSource: async () => "FUNCTION zdemo_fm_new.\nENDFUNCTION.\n",
    activate: async () => (writes.push("activate"), { success: true, messages: [], inactive: [] }),
  };
  const sap = {
    adt: async () => c,
    // Cabecera de la orden para los avisos de la vista previa: aquí no importa, la orden no existe.
    query: async () => ({ values: [] }),
    stateful: async (fn: any) =>
      fn({
        lock: async (uri: string) => (writes.push(`lock ${uri}`), { LOCK_HANDLE: "H", CORRNR: "", CORRUSER: "", IS_LOCAL: "X" }),
        unLock: async () => undefined,
        getObjectSource: c.getObjectSource,
        setObjectSource: async (url: string) => void writes.push(`save ${url}`),
      }),
  };
  const ctx = { sap, system: { id: "DEV", user: "DEV_ME", writePackages: ["ZDEMO*"] }, progress: () => {} } as any;
  return { c, ctx, writes, queries, maxRows };
}

const row = (devclass: unknown, obj_name = "ZDEMO_GROUP"): Row => ({ OBJ_NAME: obj_name, DEVCLASS: devclass });
const save = { object_name: "ZDEMO_FM_NEW", object_type: "FUNC", include: "main", source: "FUNCTION zdemo_fm_new.\nENDFUNCTION.\n", transport: "DEVK900123", activate: false, skip_syntax_check: true };
const act = { object_name: "ZDEMO_FM_NEW", object_type: "FUNC", all_inactive: false };
const ws = writeSource as ToolDef<any>;
const ac = activate as ToolDef<any>;

describe("paquete de un módulo de función nuevo e inactivo", () => {
  it("es el de su grupo de funciones, leído de TADIR R3TR FUGR", async () => {
    const { c, queries, maxRows } = setup([row("ZDEMO_A ")]);
    const o = await resolveObject(c as any, "zdemo_fm_new", "FUNC");
    expect(o).toMatchObject({ name: "ZDEMO_FM_NEW", type: "FUGR/FF", packageName: "ZDEMO_A" });
    // Se piden 2 filas para poder ver que hay más de una: con 1, la ambigüedad no se notaría.
    expect(maxRows).toEqual([2]);
    expect(queries[1]).toBe("SELECT obj_name, devclass FROM tadir WHERE pgmid = 'R3TR' AND object = 'FUGR' AND obj_name = 'ZDEMO_GROUP'");
  });

  it("en un paquete permitido, write_source y activate pasan la política", async () => {
    const { ctx, writes } = setup([row("ZDEMO_A")]);
    const p: any = await ws.preview!(save, ctx);
    expect(p.text).toMatch(/ZDEMO_FM_NEW \(FUGR\/FF\) · paquete ZDEMO_A/);
    const a: any = await ac.preview!(act, ctx);
    expect(a.text).toMatch(/Se activará ZDEMO_FM_NEW \(FUGR\/FF\)/);
    expect(writes).toEqual([]);
  });

  it("en un paquete no permitido, se rechaza en vista previa y al ejecutar, sin tocar SAP", async () => {
    const { ctx, writes } = setup([row("ZOTRO")]);
    for (const call of [() => ws.preview!(save, ctx), () => ws.run(save, ctx), () => ac.preview!(act, ctx), () => ac.run(act, ctx)]) {
      await expect(call()).rejects.toThrow(/no permite escribir en el paquete ZOTRO/);
    }
    expect(writes).toEqual([]);
  });

  it.each<[string, Row[] | Error]>([
    ["el grupo no está en TADIR", []],
    ["TADIR devuelve más de una entrada", [row("ZDEMO_A"), row("ZDEMO_B")]],
    ["la entrada no trae paquete", [row("  ")]],
    ["el paquete no llega como texto", [row({ "#text": "ZDEMO_A" })]],
    ["la entrada es de otro grupo", [row("ZDEMO_A", "ZDEMO_GROUP2")]],
    ["la consulta a TADIR falla", new Error("sin vista previa de datos")],
  ])("si %s, el paquete no se conoce y no se escribe", async (_caso, tadir) => {
    const { c, ctx, writes } = setup(tadir);
    expect((await resolveObject(c as any, "ZDEMO_FM_NEW", "FUNC")).packageName).toBeUndefined();
    for (const call of [() => ws.preview!(save, ctx), () => ws.run(save, ctx), () => ac.preview!(act, ctx), () => ac.run(act, ctx)]) {
      await expect(call()).rejects.toThrow(/no se pudo saber el paquete de ZDEMO_FM_NEW/);
    }
    expect(writes).toEqual([]);
  });

  it("en un paquete permitido, el guardado va al módulo del mismo grupo que se comprobó", async () => {
    const { ctx, writes } = setup([row("ZDEMO_A")]);
    const r: any = await ws.run(save, ctx);
    expect(typeof r === "string" ? r : r.text).toMatch(/ZDEMO_FM_NEW guardado/);
    const uri = "/sap/bc/adt/functions/groups/zdemo_group/fmodules/zdemo_fm_new";
    expect(writes).toEqual([`lock ${uri}`, `save ${uri}/source/main`]);
  });

  it("si el grupo cambia de paquete después de la vista previa, al ejecutar se vuelve a comprobar y no se escribe", async () => {
    const tadir = [row("ZDEMO_A")];
    const { ctx, writes } = setup(tadir);
    const p: any = await ws.preview!(save, ctx);
    const a: any = await ac.preview!(act, ctx);
    tadir[0] = row("ZOTRO");
    await expect(ws.run(save, { ...ctx, confirmedState: p.state })).rejects.toThrow(/no permite escribir en el paquete ZOTRO/);
    await expect(ac.run(act, { ...ctx, confirmedState: a.state })).rejects.toThrow(/no permite escribir en el paquete ZOTRO/);
    expect(writes).toEqual([]);
  });

  it("si la búsqueda de SAP sí devuelve el módulo, manda su paquete y no se consulta el directorio", async () => {
    const { c, ctx, writes, queries } = setup([row("ZDEMO_A")]);
    const hit = (pkg?: string) => [{ "adtcore:name": "ZDEMO_FM_NEW", "adtcore:type": "FUGR/FF", "adtcore:uri": "/sap/bc/adt/functions/groups/zotro_group/fmodules/zdemo_fm_new", "adtcore:packageName": pkg }];
    (c as any).searchObject = async () => hit("ZOTRO");
    await expect(ws.run(save, ctx)).rejects.toThrow(/no permite escribir en el paquete ZOTRO/);
    (c as any).searchObject = async () => hit(undefined);
    await expect(ws.run(save, ctx)).rejects.toThrow(/no se pudo saber el paquete de ZDEMO_FM_NEW/);
    expect(queries).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("activate con varios objetos: un solo módulo en paquete ajeno hace rechazar toda la lista", async () => {
    const { c, ctx, writes } = setup([row("ZOTRO")]);
    (c as any).searchObject = async (name: string) =>
      name === "ZDEMO_REP" ? [{ "adtcore:name": "ZDEMO_REP", "adtcore:type": "PROG/P", "adtcore:uri": "/sap/bc/adt/programs/programs/zdemo_rep", "adtcore:packageName": "ZDEMO_A" }] : [];
    const objects = [{ name: "ZDEMO_REP", type: "PROG" }, { name: "ZDEMO_FM_NEW", type: "FUNC" }];
    await expect(ac.preview!({ objects, all_inactive: false }, ctx)).rejects.toThrow(/no permite escribir en el paquete ZOTRO/);
    await expect(ac.run({ objects, all_inactive: false }, ctx)).rejects.toThrow(/no permite escribir en el paquete ZOTRO/);
    (c as any).inactiveObjects = async () =>
      [["ZDEMO_REP", "PROG/P", "/sap/bc/adt/programs/programs/zdemo_rep"], ["ZDEMO_FM_NEW", "FUGR/FF", "/sap/bc/adt/functions/groups/zdemo_group/fmodules/zdemo_fm_new"]].map(([n, t, u]) => ({
        object: { "adtcore:name": n, "adtcore:type": t, "adtcore:uri": u, "adtcore:parentUri": "", user: "DEV_ME", deleted: false },
      }));
    await expect(ac.run({ all_inactive: true }, ctx)).rejects.toThrow(/no permite escribir en el paquete ZOTRO/);
    expect(writes).toEqual([]);
  });

  it("write_text_elements no escribe textos por un módulo de función: su ruta sería la del grupo homónimo", async () => {
    const wt = (textTools as any[]).find((t: any) => t.name === "write_text_elements") as ToolDef<any>;
    const { c, ctx, writes } = setup([row("ZDEMO_A")]);
    const texts: string[] = [];
    (c as any).getTextElements = async (url: string) => (texts.push(url), { textElements: [] });
    const args = { object_name: "ZDEMO_FM_NEW", object_type: "FUNC", category: "symbols", elements: [{ id: "001", text: "x" }], transport: "DEVK900123" };
    await expect(wt.preview!(args, ctx)).rejects.toThrow(/los textos pertenecen a su grupo de funciones/);
    await expect(wt.run(args, ctx)).rejects.toThrow(/los textos pertenecen a su grupo de funciones/);
    expect(texts).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("el nombre del grupo va como literal escapado en la consulta", async () => {
    const { c, queries } = setup([], "ZDEMO' OR '1' = '1");
    expect((await resolveObject(c as any, "ZDEMO_FM_NEW", "FUNC")).packageName).toBeUndefined();
    expect(queries[1]).toContain("obj_name = 'ZDEMO'' OR ''1'' = ''1'");
  });

  it("sin writePackages nada cambia: el módulo se resuelve igual aunque TADIR no responda", async () => {
    const { ctx } = setup(new Error("sin vista previa de datos"));
    ctx.system.writePackages = undefined;
    const p: any = await ws.preview!(save, ctx);
    expect(p.text).toMatch(/ZDEMO_FM_NEW \(FUGR\/FF\) · paquete \?/);
  });
});
