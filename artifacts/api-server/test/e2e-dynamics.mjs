// E2E del módulo Dinámicas: catálogo, permisos, crear producto de canje y dinámica nueva,
// editar una dinámica existente (regenera sus tramos con los mismos ids) y validación de ventas.
import { spawn } from "node:child_process";
import pg from "pg";

const { Pool } = pg;
const port = Number(process.env.E2E_DYN_PORT || 8097);
const base = `http://127.0.0.1:${port}/api`;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for E2E.");

const server = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
  cwd: new URL("..", import.meta.url),
  env: { ...process.env, PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stderr.on("data", (chunk) => process.stderr.write(chunk));
const pool = new Pool({ connectionString: databaseUrl });

async function call(path, options = {}) {
  const response = await fetch(base + path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, body };
}
async function request(path, options = {}) {
  const result = await call(path, options);
  if (!result.ok) throw new Error(`${options.method || "GET"} ${path} -> ${result.status}: ${JSON.stringify(result.body)}`);
  return result.body;
}
async function waitForHealth() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      if ((await fetch(base + "/healthz")).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("API did not become healthy.");
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
async function stockOf(id) {
  const result = await pool.query("SELECT stock FROM warehouses WHERE id=$1", [id]);
  return result.rows[0]?.stock || {};
}
async function rulesOf(program) {
  const result = await pool.query(
    "SELECT id,min_quantity,max_quantity,accessory,items,status,sale_mode,repeatable FROM redemption_rules WHERE coalesce(data->>'program','TRADICIONAL')=$1 ORDER BY id",
    [program],
  );
  return result.rows;
}

const admin = { id: "USR-DY-ADMIN", dni: "99997771", name: "DY Admin", role: "ADMIN", status: "ACTIVO", password: "DY-admin-2026" };
const analyst = { id: "USR-DY-ANA", dni: "99997772", name: "DY Analista", role: "ANALISTA", status: "ACTIVO", password: "DY-ana-2026" };
const coordinator = { id: "USR-DY-COO", dni: "99997773", name: "DY Coordinador", role: "COORDINADOR", status: "ACTIVO", password: "DY-coo-2026" };
const promoter = { id: "USR-DY-PROM", dni: "99997774", name: "DY Promotor", role: "PROMOTOR PERMANENTE", status: "ACTIVO", password: "DY-prom-2026" };
const markets = [
  { id: "MKT-DY-AQP", name: "MERCADO SAN CAMILO", region: "AREQUIPA", department: "AREQUIPA", province: "AREQUIPA", district: "AREQUIPA", status: "ACTIVO", warehouseId: "ALM-DY-AQP" },
  { id: "MKT-DY-LIMA", name: "MERCADO DY LIMA", region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA", status: "ACTIVO", warehouseId: "ALM-DY-LIMA" },
];
const clients = markets.map((market, index) => ({
  id: `CLI-DY-${index}`, code: `DY00${index}`, name: `CLIENTE DY ${index}`, category: "MIXTO", marketId: market.id, status: "ACTIVO",
}));
const now = new Date().toISOString();
const products = [
  { sku: "DY-PLANCHA", product: "PANETON TODINNO DY", brand: "TODINNO", presentation: "CAJA", unitsPerPackage: 1, unitsPerPlancha: 6, unitPrice: 12, totalPrice: 12, status: "ACTIVO", updatedAt: now },
];
function planchaSale(id, market, client, planchas, extra) {
  return {
    id, promoterId: promoter.id, clientId: client.id, marketId: market.id,
    mode: "PLANCHAS", planchas, units: planchas * 6, amountSoles: planchas * 72,
    unitPrices: { "DY-PLANCHA": 12 },
    planchaLines: [{ sku: "DY-PLANCHA", product: "PANETON TODINNO DY", units: planchas * 6, unitPrice: 12, presentation: "CAJA" }],
    mix: { "PANETON TODINNO DY": planchas * 6 },
    finalClientName: "CLIENTE FINAL DY", redemptionCount: 1, planchaAccessory: "NINGUNO",
    receiptPhoto: "/api/dy-boleta.jpg", exchangePhoto: "/api/dy-canje.jpg",
    date: now, updatedAt: now, status: "PENDIENTE",
    ...extra,
  };
}

try {
  await waitForHealth();
  await pool.query("DELETE FROM warehouse_movements WHERE warehouse_id LIKE 'ALM-DY-%'");
  await pool.query("DELETE FROM warehouses WHERE id LIKE 'ALM-DY-%'");
  await pool.query("DELETE FROM sale_items WHERE sale_id LIKE 'VTA-DY-%'").catch(() => undefined);
  await pool.query("DELETE FROM sales WHERE id LIKE 'VTA-DY-%'");
  await pool.query("DELETE FROM warehouse_movements WHERE data->>'referenceId' LIKE 'SALE:VTA-DY-%'");
  await pool.query("DELETE FROM redemption_rules WHERE data->>'program'='CANJE_TAZAS_AREQUIPA'");
  await pool.query("DELETE FROM canje_programs WHERE id='CANJE_TAZAS_AREQUIPA'");
  await pool.query("DELETE FROM canje_items WHERE id='TAZA_TODINNO'");
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { markets, users: [admin, analyst, coordinator, promoter], clients, productPrices: products, categories: [{ id: "MIXTO", name: "MIXTO", status: "ACTIVO", updatedAt: now }] } }),
  });
  const adminHeaders = { "x-admin-dni": admin.dni, "x-admin-key": admin.password };
  const analystHeaders = { "x-admin-dni": analyst.dni, "x-admin-key": analyst.password };
  const coordinatorHeaders = { "x-admin-dni": coordinator.dni, "x-admin-key": coordinator.password };
  await request("/app-storage/assignments", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ assignment: { promoterId: promoter.id, marketIds: markets.map((m) => m.id), clientIds: clients.map((c) => c.id) } }),
  });
  for (const [id, location] of [
    ["ALM-DY-AQP", { region: "AREQUIPA", department: "AREQUIPA", province: "AREQUIPA", district: "AREQUIPA" }],
    ["ALM-DY-LIMA", { region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA" }],
  ])
    await request("/app-storage/warehouses", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ warehouse: { id, name: `ALMACEN ${id}`, ...location, status: "ACTIVO" } }),
    });

  // 1) Catálogo: las 9 dinámicas de siempre, con su tabla por bloques.
  const catalog = await request("/app-storage/canje-catalog");
  const ids = catalog.programs.map((program) => program.id);
  for (const id of ["TRADICIONAL", "EXCEPCIONAL_BATEAS", "SOLO_AVENA", "SOLO_AVENA_ANTIGUA", "EXCEPCIONAL", "EXCEPCIONAL_ANTIGUA", "LECHE_CUSCO", "CANJE_HUARAZ", "SIN_CANJE"])
    assert(ids.includes(id), `Falta la dinámica ${id} en el catálogo.`);
  assert(catalog.configs.LECHE_CUSCO.blocks["80"].LECHE === 40, "Leche 80 planchas no es 40 en el catálogo.");
  assert(catalog.configs.TRADICIONAL.blocks["10"].AVENA === 30 && catalog.configs.TRADICIONAL.accessories.perBlock["80"] === 4, "Tradicional no se leyó bien de la Tabla Canjes.");
  assert(catalog.items.some((item) => item.id === "CHALECO"), "Faltan productos de canje.");

  // 2) Permisos: solo Admin y Analista.
  const denied = await call("/app-storage/canje-programs", { method: "POST", headers: coordinatorHeaders, body: JSON.stringify({ isNew: true, program: { name: "X" }, config: {} }) });
  assert(denied.status === 403, `Coordinador pudo crear una dinámica (${denied.status}).`);
  const deniedItem = await call("/app-storage/canje-items", { method: "POST", body: JSON.stringify({ item: { name: "X", isNew: true } }) });
  assert(deniedItem.status === 403, `Sin sesión se pudo crear un producto de canje (${deniedItem.status}).`);

  // 3) Analista crea un producto de canje nuevo.
  const itemResult = await request("/app-storage/canje-items", { method: "POST", headers: analystHeaders, body: JSON.stringify({ item: { name: "Taza Todinno", isNew: true } }) });
  assert(itemResult.items.some((item) => item.id === "TAZA_TODINNO" && item.name === "Taza Todinno"), "No se creó el producto Taza Todinno.");
  const duplicate = await call("/app-storage/canje-items", { method: "POST", headers: analystHeaders, body: JSON.stringify({ item: { name: "Taza Todinno", isNew: true } }) });
  assert(duplicate.status === 409, "Se pudo crear dos veces el mismo producto de canje.");

  // 4) Validaciones al crear una dinámica.
  const tazasProgram = {
    name: "Canje Tazas (Arequipa)", groupName: "Tazas", versionName: "Tazas", detail: "Tazas Todinno desde 4 planchas",
    order: 60, status: "ACTIVO", zones: { mode: "ONLY", list: ["AREQUIPA"] }, fallbackId: "EXCEPCIONAL_BATEAS", multiplier: true,
  };
  const tazasConfig = { blocks: { 1: {}, 4: { TAZA_TODINNO: 1 }, 10: { TAZA_TODINNO: 3 }, 80: { TAZA_TODINNO: 20 } }, units: [], minis: {}, accessories: { options: [] } };
  const noZones = await call("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ isNew: true, program: { ...tazasProgram, zones: { mode: "ONLY", list: [] } }, config: tazasConfig }) });
  assert(noZones.status === 400, "Se aceptó 'Solo en estas zonas' sin zonas.");
  const unknownItem = await call("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ isNew: true, program: tazasProgram, config: { ...tazasConfig, blocks: { 4: { PLATO_X: 1 } } } }) });
  assert(unknownItem.status === 400 && String(unknownItem.body.message).includes("PLATO_X"), "Se aceptó un producto de canje no registrado.");
  const empty = await call("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ isNew: true, program: tazasProgram, config: {} }) });
  assert(empty.status === 400, "Se aceptó una dinámica sin ningún canje.");
  const badFallback = await call("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ isNew: true, program: { ...tazasProgram, fallbackId: "NO_EXISTE" }, config: tazasConfig }) });
  assert(badFallback.status === 400, "Se aceptó una dinámica de respaldo inexistente.");

  // 5) Analista crea la dinámica: se generan sus tramos por bloques.
  const created = await request("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ isNew: true, program: tazasProgram, config: tazasConfig }) });
  assert(created.saved === "CANJE_TAZAS_AREQUIPA", `Código inesperado: ${created.saved}`);
  assert(created.rulesSaved === 9, `Tramos generados: ${created.rulesSaved} (esperado 9: 4, 5–7, 8–9, 10, 11–13, 14–19, 20–79, 80, 81+).`);
  const tazasRules = await rulesOf("CANJE_TAZAS_AREQUIPA");
  const byMin = Object.fromEntries(tazasRules.map((rule) => [rule.min_quantity, rule.items.TAZA_TODINNO]));
  assert(byMin[8] === 2 && byMin[14] === 4 && byMin[20] === 6 && byMin[81] === 23, `Tramos de Tazas incorrectos: ${JSON.stringify(byMin)}`);
  const again = await call("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ isNew: true, program: tazasProgram, config: tazasConfig }) });
  assert(again.status === 409, "Se pudo crear dos veces la misma dinámica.");

  // 6) El almacén de Arequipa acepta stock del producto nuevo; una venta en Arequipa lo descuenta.
  await request("/app-storage/warehouses/ALM-DY-AQP/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ initial: true, quantities: { TAZA_TODINNO: 100, AVENA: 50 } }) });
  assert(Number((await stockOf("ALM-DY-AQP")).TAZA_TODINNO) === 100, "El almacén no guardó el stock de Taza Todinno.");
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-DY-AQP-14", markets[0], clients[0], 14, {
      canjeProgram: "CANJE_TAZAS_AREQUIPA", redemptionRuleId: tazasRules.find((rule) => Number(rule.min_quantity) === 14).id,
      bonus: "4 Taza Todinno", redemptionItems: { TAZA_TODINNO: 4 },
    })] } }),
  });
  assert(Number((await stockOf("ALM-DY-AQP")).TAZA_TODINNO) === 96, `La venta con Tazas no descontó 4 (stock ${(await stockOf("ALM-DY-AQP")).TAZA_TODINNO}).`);
  const saved = await pool.query("SELECT data FROM sales WHERE id='VTA-DY-AQP-14'");
  assert(saved.rows[0]?.data?.canjeProgram === "CANJE_TAZAS_AREQUIPA", "La venta no guardó la dinámica nueva.");

  // 7) Fuera de su zona: rechazada.
  const outside = await call("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-DY-LIMA-10", markets[1], clients[1], 10, {
      canjeProgram: "CANJE_TAZAS_AREQUIPA", redemptionRuleId: tazasRules.find((rule) => Number(rule.min_quantity) === 10).id,
      bonus: "3 Taza Todinno", redemptionItems: { TAZA_TODINNO: 3 },
    })] } }),
  });
  assert(!outside.ok && String(outside.body.message || "").includes("Arequipa"), `Tazas en Lima no fue rechazada: ${JSON.stringify(outside.body)}`);

  // 8) Editar una dinámica existente (Leche): regenera sus tramos con los MISMOS ids.
  const lecheBefore = await rulesOf("LECHE_CUSCO");
  const lecheProgram = catalog.programs.find((program) => program.id === "LECHE_CUSCO");
  const lecheConfig = structuredClone(catalog.configs.LECHE_CUSCO);
  lecheConfig.blocks["80"] = { LECHE: 45 };
  const edited = await request("/app-storage/canje-programs", { method: "POST", headers: adminHeaders, body: JSON.stringify({ isNew: false, program: lecheProgram, config: lecheConfig }) });
  const lecheAfter = await rulesOf("LECHE_CUSCO");
  assert(edited.rulesSaved === 9 && edited.rulesDisabled === 0, `Leche: ${edited.rulesSaved} tramos, ${edited.rulesDisabled} desactivados.`);
  assert(JSON.stringify(lecheAfter.map((rule) => rule.id)) === JSON.stringify(lecheBefore.map((rule) => rule.id)), "Al editar Leche cambiaron los ids de sus tramos.");
  const p80 = lecheAfter.find((rule) => rule.id === "RR-LEC-P80");
  const p81 = lecheAfter.find((rule) => rule.id === "RR-LEC-P81");
  assert(p80.items.LECHE === 45 && p81.items.LECHE === 59, `Leche 80/81 tras editar: ${p80.items.LECHE}/${p81.items.LECHE}.`);
  lecheConfig.blocks["80"] = { LECHE: 40 };
  await request("/app-storage/canje-programs", { method: "POST", headers: adminHeaders, body: JSON.stringify({ isNew: false, program: lecheProgram, config: lecheConfig }) });
  assert((await rulesOf("LECHE_CUSCO")).find((rule) => rule.id === "RR-LEC-P80").items.LECHE === 40, "No se pudo volver Leche a 40.");

  // 9) Guardar la Tradicional sin cambios no altera ninguna de sus 27 filas.
  const tradBefore = await rulesOf("TRADICIONAL");
  const tradSaved = await request("/app-storage/canje-programs", {
    method: "POST", headers: adminHeaders,
    body: JSON.stringify({ isNew: false, program: catalog.programs.find((program) => program.id === "TRADICIONAL"), config: catalog.configs.TRADICIONAL }),
  });
  const tradAfter = await rulesOf("TRADICIONAL");
  const strip = (rows) => JSON.stringify(rows.map((row) => [row.id, row.min_quantity, row.max_quantity, row.accessory, row.items, row.status, row.sale_mode, row.repeatable]));
  assert(tradSaved.rulesSaved === 27 && tradSaved.rulesDisabled === 0 && strip(tradAfter) === strip(tradBefore), "Guardar Tradicional sin cambios alteró la Tabla Canjes.");

  // 10) No se puede desactivar un producto que usa una dinámica activa.
  const inUse = await call("/app-storage/canje-items", { method: "POST", headers: analystHeaders, body: JSON.stringify({ item: { id: "TAZA_TODINNO", name: "Taza Todinno", status: "INACTIVO" } }) });
  assert(inUse.status === 400 && String(inUse.body.message).includes("Tazas"), "Se desactivó un producto usado por una dinámica activa.");

  // 11) Editar venta: cambiar la dinámica de canje (devuelve lo anterior al Almacén y descuenta lo nuevo).
  await request("/app-storage/warehouses/ALM-DY-LIMA/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ initial: true, quantities: { AVENA: 50, SPAGHETTI: 20, BATEA: 1 } }) });
  const exbRules = await rulesOf("EXCEPCIONAL_BATEAS");
  const exbP1 = exbRules.find((rule) => Number(rule.min_quantity) === 1 && Number(rule.max_quantity) === 1 && rule.sale_mode === "PLANCHAS" && rule.accessory === "NINGUNO");
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-DY-EDIT-1", markets[1], clients[1], 1, {
      canjeProgram: "EXCEPCIONAL_BATEAS", redemptionRuleId: exbP1.id, bonus: "1 Batea", redemptionItems: { BATEA: 1 },
    })] } }),
  });
  let lima = await stockOf("ALM-DY-LIMA");
  assert(Number(lima.BATEA) === 0 && Number(lima.AVENA) === 50, `Venta inicial: Batea ${lima.BATEA}, Avena ${lima.AVENA}.`);
  const saleOf = async () => (await pool.query("SELECT data FROM sales WHERE id='VTA-DY-EDIT-1'")).rows[0].data;
  const editSale = async (patch) =>
    call("/app-storage/admin/sales/VTA-DY-EDIT-1", { method: "PUT", headers: adminHeaders, body: JSON.stringify({ sale: { ...(await saleOf()), ...patch } }) });
  // a) Tradicional nueva -> Tradicional antigua (3 Avena + 1 Spaghetti)
  let edited2 = await editSale({ canjeProgram: "TRADICIONAL", canjeEdited: true, bonus: "3 Avena + 1 Spaghetti", redemptionItems: { AVENA: 3, SPAGHETTI: 1 }, redemptionCount: 1 });
  assert(edited2.ok, `Cambio a Tradicional antigua falló: ${JSON.stringify(edited2.body)}`);
  lima = await stockOf("ALM-DY-LIMA");
  let current = await saleOf();
  assert(current.canjeProgram === "TRADICIONAL" && current.redemptionItems.AVENA === 3 && !current.redemptionItems.BATEA, `Venta tras cambio: ${JSON.stringify(current.redemptionItems)} ${current.canjeProgram}`);
  assert(Number(lima.BATEA) === 1 && Number(lima.AVENA) === 47 && Number(lima.SPAGHETTI) === 19, `Almacén tras cambio: Batea ${lima.BATEA}, Avena ${lima.AVENA}, Spaghetti ${lima.SPAGHETTI}.`);
  // b) -> Venta sin canjes: se quita el canje y vuelve todo al Almacén
  edited2 = await editSale({ canjeProgram: "SIN_CANJE", canjeEdited: true, bonus: undefined, redemptionItems: undefined, redemptionCount: 0 });
  assert(edited2.ok, `Cambio a Venta sin canjes falló: ${JSON.stringify(edited2.body)}`);
  lima = await stockOf("ALM-DY-LIMA");
  current = await saleOf();
  assert(current.canjeProgram === "SIN_CANJE" && !current.bonus && !current.redemptionItems && current.noCanjeReason === "VENTA_SIN_CANJES", `Venta sin canjes: ${JSON.stringify({ p: current.canjeProgram, b: current.bonus, r: current.noCanjeReason })}`);
  assert(Number(lima.AVENA) === 50 && Number(lima.SPAGHETTI) === 20 && Number(lima.BATEA) === 1, `Almacén tras quitar canje: Avena ${lima.AVENA}, Spaghetti ${lima.SPAGHETTI}, Batea ${lima.BATEA}.`);
  // c) Venta sin canjes -> Excepcional antigua (2 Spaghetti)
  edited2 = await editSale({ canjeProgram: "EXCEPCIONAL_ANTIGUA", canjeEdited: true, bonus: "2 Spaghetti", redemptionItems: { SPAGHETTI: 2 }, redemptionCount: 1 });
  assert(edited2.ok, `Volver a dar canje falló: ${JSON.stringify(edited2.body)}`);
  lima = await stockOf("ALM-DY-LIMA");
  current = await saleOf();
  assert(current.canjeProgram === "EXCEPCIONAL_ANTIGUA" && current.redemptionItems.SPAGHETTI === 2 && current.noCanjeReason === undefined && Number(lima.SPAGHETTI) === 18, `Excepcional antigua: ${JSON.stringify(current.redemptionItems)}, Spaghetti ${lima.SPAGHETTI}, motivo ${current.noCanjeReason}`);
  // d) Sin stock suficiente: no se guarda
  const noStock = await editSale({ canjeProgram: "TRADICIONAL", canjeEdited: true, bonus: "3 Avena + 1 Spaghetti + 1 Batea", redemptionItems: { AVENA: 3, SPAGHETTI: 1, BATEA: 5 }, redemptionCount: 1 });
  assert(!noStock.ok && String(noStock.body.message).includes("Stock insuficiente"), `Se aceptó un canje sin stock: ${JSON.stringify(noStock.body)}`);
  // e) Dinámica de otra zona: rechazada
  const otherZone = await editSale({ canjeProgram: "LECHE_CUSCO", canjeEdited: true, bonus: "5 Leche", redemptionItems: { LECHE: 5 }, redemptionCount: 1 });
  assert(!otherZone.ok && String(otherZone.body.message).includes("Cusco"), `Se aceptó Leche en Lima: ${JSON.stringify(otherZone.body)}`);
  assert(Number((await stockOf("ALM-DY-LIMA")).SPAGHETTI) === 18 && (await saleOf()).canjeProgram === "EXCEPCIONAL_ANTIGUA", "Un cambio rechazado alteró la venta o el Almacén.");

  console.log("E2E DYNAMICS OK: catálogo -> permisos -> producto nuevo -> dinámica nueva -> stock y venta -> fuera de zona -> editar Leche -> Tradicional intacta -> editar venta: cambiar dinámica / sin canjes / sin stock / otra zona");
} finally {
  await pool.end().catch(() => undefined);
  server.kill("SIGTERM");
}
