// E2E Mandiles: dinámica solo para ciertos mercados (Productores, Unicachi Norte, Belaunde, Huamantanga, Pro, 3 Regiones).
// Al crearse busca esos mercados por nombre; el Mandil es obligatorio desde 4 planchas.
import { spawn } from "node:child_process";
import pg from "pg";

const { Pool } = pg;
const port = Number(process.env.E2E_MANDIL_PORT || 8100);
const base = `http://127.0.0.1:${port}/api`;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for E2E.");

let server;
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

const admin = { id: "USR-MD-ADMIN", dni: "99996681", name: "MD Admin", role: "ADMIN", status: "ACTIVO", password: "MD-admin-2026" };
const analyst = { id: "USR-MD-ANA", dni: "99996682", name: "MD Analista", role: "ANALISTA", status: "ACTIVO", password: "MD-ana-2026" };
const coordinator = { id: "USR-MD-COO", dni: "99996683", name: "MD Coordinador", role: "COORDINADOR", status: "ACTIVO", password: "MD-coo-2026" };
const promoter = { id: "USR-MD-PROM", dni: "99996684", name: "MD Promotor", role: "PROMOTOR PERMANENTE", status: "ACTIVO", password: "MD-prom-2026" };
const now = new Date().toISOString();
const products = [
  { sku: "MD-PLANCHA", product: "PANETON TODINNO BT", brand: "TODINNO", presentation: "CAJA", unitsPerPackage: 1, unitsPerPlancha: 6, unitPrice: 12, totalPrice: 12, status: "ACTIVO", updatedAt: now },
];
function planchaSale(id, market, client, planchas, extra) {
  return {
    id, promoterId: promoter.id, clientId: client.id, marketId: market.id,
    mode: "PLANCHAS", planchas, units: planchas * 6, amountSoles: planchas * 72,
    unitPrices: { "MD-PLANCHA": 12 },
    planchaLines: [{ sku: "MD-PLANCHA", product: "PANETON TODINNO BT", units: planchas * 6, unitPrice: 12, presentation: "CAJA" }],
    mix: { "PANETON TODINNO BT": planchas * 6 },
    finalClientName: "CLIENTE FINAL BT", redemptionCount: 1, planchaAccessory: "NINGUNO",
    receiptPhoto: "/api/bt-boleta.jpg", exchangePhoto: "/api/bt-canje.jpg",
    date: now, updatedAt: now, status: "PENDIENTE",
    ...extra,
  };
}


const mk = (id, name, warehouseId) => ({ id, name, region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA", status: "ACTIVO", warehouseId });
const marketList = [
  mk("MKT-MD-PROD", "MERCADO PRODUCTORES", "ALM-MD-A"),
  mk("MKT-MD-UNI", "MERCADO UNICACHI NORTE", "ALM-MD-A"),
  mk("MKT-MD-BEL", "Mercado Belaúnde", "ALM-MD-B"),
  mk("MKT-MD-HUA", "HUAMANTANGA", "ALM-MD-B"),
  mk("MKT-MD-PRO", "MERCADO PRO", "ALM-MD-B"),
  mk("MKT-MD-3R", "MERCADO 3 REGIONES", "ALM-MD-B"),
  mk("MKT-MD-PRGS", "MERCADO PROGRESO", "ALM-MD-C"),
  mk("MKT-MD-OTRO", "MERCADO UNICACHI SUR", "ALM-MD-C"),
  mk("MKT-PL-CIU", "MERCADO CIUDAD", "ALM-MD-D"),
  mk("MKT-PL-CDD", "MERCADO CIUDAD DE DIOS", "ALM-MD-D"),
  mk("MKT-PL-LAP", "Mercado Mayorista La Parada", "ALM-MD-D"),
  mk("MKT-PL-UB", "UNIÓN BAYÓVAR", "ALM-MD-D"),
  mk("MKT-PL-EB", "MDO. EL BOSQUE", "ALM-MD-D"),
  // Nombre largo: entra solo porque está en el almacén Productores.
  mk("MKT-MD-PSA", "MAYORISTA PRODUCTORES SANTA ANITA", "ALM-MD-PROD"),
  // Mismo tipo de nombre en otro almacén: no entra.
  mk("MKT-MD-PDS", "PRODUCTORES DEL SUR", "ALM-MD-C"),
];
// "Ciudad" a secas ya no es de Polos: es "Ciudad de Dios" (almacén Unicachi Sur).
const expectedPolos = ["MKT-MD-OTRO", "MKT-PL-CDD", "MKT-PL-LAP", "MKT-PL-UB", "MKT-PL-EB"].sort();
const expected = ["MKT-MD-PROD", "MKT-MD-UNI", "MKT-MD-BEL", "MKT-MD-HUA", "MKT-MD-PRO", "MKT-MD-3R", "MKT-MD-PSA"].sort();

const startServer = () => {
  server = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stderr.on("data", (chunk) => process.stderr.write(chunk));
};
try {
  // Primer arranque: crea las tablas.
  startServer();
  await waitForHealth();
  server.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 800));
  // Mercados ya existentes cuando el servidor crea la dinámica Mandiles (como en producción).
  await pool.query("DELETE FROM canje_programs WHERE id IN ('MANDILES','POLOS')");
  await pool.query("DELETE FROM redemption_rules WHERE data->>'program' IN ('MANDILES','POLOS')");
  for (const market of marketList)
    await pool.query(
      `INSERT INTO markets (id,name,region,department,province,district,status,data) VALUES ($1,$2,'LIMA','LIMA','LIMA','LIMA','ACTIVO',$3)
       ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,data=EXCLUDED.data`,
      [market.id, market.name, market],
    );
  await pool.query(
    `INSERT INTO warehouses (id,name,status,market_ids,data) VALUES ('ALM-MD-PROD','ALMACEN PRODUCTORES','ACTIVO','{MKT-MD-PSA}','{}')
     ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,market_ids=EXCLUDED.market_ids`,
  );
  startServer();
  await waitForHealth();
  const catalog = await request("/app-storage/canje-catalog");
  const mandiles = catalog.programs.find((program) => program.id === "MANDILES");
  assert(mandiles && mandiles.zones.mode === "MARKETS", `Falta la dinámica Mandiles: ${JSON.stringify(mandiles)}`);
  const found = [...mandiles.zones.markets].filter((id) => id.startsWith("MKT-MD-")).sort();
  assert(JSON.stringify(found) === JSON.stringify(expected), `Mercados de Mandiles: ${JSON.stringify(found)}`);
  const polos = catalog.programs.find((program) => program.id === "POLOS");
  const foundPolos = [...(polos?.zones.markets || [])].filter((id) => /^MKT-(MD|PL)-/.test(id)).sort();
  assert(JSON.stringify(foundPolos) === JSON.stringify(expectedPolos), `Mercados de Polos: ${JSON.stringify(foundPolos)}`);
  const polosCfg = catalog.configs.POLOS;
  assert(polosCfg.blocks["4"].POLO === 1 && polosCfg.blocks["10"].SPAGHETTI === 6 && polosCfg.blocks["80"].AVENA === 120 && polosCfg.minis.half.AVENA === 2 && polosCfg.units[0].items.AVENA === 1, `Tabla Polos: ${JSON.stringify(polosCfg)}`);
  // Dinámica ya creada con la lista anterior (versión 1) y un mercado marcado a mano: al arrancar se suman
  // los de la lista nueva sin quitar el manual.
  await pool.query(
    `UPDATE canje_programs SET data = data || '{"marketsVersion":1}'::jsonb || jsonb_build_object('zones', jsonb_build_object('mode','MARKETS','list','[]'::jsonb,'markets','["MKT-MANUAL"]'::jsonb)) WHERE id='MANDILES'`,
  );
  server.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 800));
  startServer();
  await waitForHealth();
  const resynced = (await request("/app-storage/canje-catalog")).programs.find((program) => program.id === "MANDILES");
  const resyncedIds = [...resynced.zones.markets].sort();
  assert(JSON.stringify(resyncedIds) === JSON.stringify(["MKT-MANUAL", ...expected].sort()), `Mandiles tras actualizar la lista: ${JSON.stringify(resyncedIds)}`);
  const cfg = catalog.configs.MANDILES;
  assert(cfg.blocks["4"].MANDIL === 1 && cfg.blocks["10"].AVENA === 18 && cfg.blocks["80"].SPAGHETTI === 94, `Tabla Mandiles: ${JSON.stringify(cfg.blocks)}`);

  const clients = [
    { id: "CLI-MD-PROD", code: "MD001", name: "CLIENTE MD PROD", category: "MIXTO", marketId: "MKT-MD-PROD", status: "ACTIVO" },
    { id: "CLI-MD-PRGS", code: "MD002", name: "CLIENTE MD PRGS", category: "MIXTO", marketId: "MKT-MD-PRGS", status: "ACTIVO" },
    { id: "CLI-MD-USUR", code: "MD003", name: "CLIENTE MD USUR", category: "MIXTO", marketId: "MKT-MD-OTRO", status: "ACTIVO" },
  ];
  await pool.query("DELETE FROM warehouse_movements WHERE warehouse_id LIKE 'ALM-MD-%'");
  await pool.query("DELETE FROM warehouses WHERE id LIKE 'ALM-MD-%'");
  await pool.query("DELETE FROM sales WHERE id LIKE 'VTA-MD-%'");
  await request("/app-storage/sync", {
    method: "POST",
    body: JSON.stringify({ snapshot: { markets: marketList, users: [admin, analyst, coordinator, promoter], clients, productPrices: products, categories: [{ id: "MIXTO", name: "MIXTO", status: "ACTIVO", updatedAt: now }] } }),
  });
  const adminHeaders = { "x-admin-dni": admin.dni, "x-admin-key": admin.password };
  const analystHeaders = { "x-admin-dni": analyst.dni, "x-admin-key": analyst.password };
  await request("/app-storage/assignments", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ assignment: { promoterId: promoter.id, marketIds: ["MKT-MD-PROD", "MKT-MD-PRGS", "MKT-MD-OTRO"], clientIds: clients.map((c) => c.id) } }),
  });
  for (const id of ["ALM-MD-A", "ALM-MD-C"])
    await request("/app-storage/warehouses", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ warehouse: { id, name: `ALMACEN ${id}`, region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA", status: "ACTIVO" } }),
    });
  await request("/app-storage/warehouses/ALM-MD-A/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ initial: true, quantities: { AVENA: 100, SPAGHETTI: 50 } }) });
  await request("/app-storage/warehouses/ALM-MD-C/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ initial: true, quantities: { AVENA: 100, SPAGHETTI: 50, MANDIL: 5 } }) });
  const rules = (await pool.query("SELECT id,min_quantity,max_quantity FROM redemption_rules WHERE data->>'program'='MANDILES' AND sale_mode='PLANCHAS' AND quantity_basis='PLANCHAS' AND cardinality(eligible_skus)=0 AND status='ACTIVO'")).rows;
  const rule = (n) => rules.find((r) => Number(r.min_quantity) <= n && (r.max_quantity === null || n <= Number(r.max_quantity))).id;
  const prodMarket = marketList[0];
  const sync = (sale) => call("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [sale] } }) });

  // 1) 4 planchas sin Mandil en el almacén -> rechazada (Mandil obligatorio).
  let result = await sync(planchaSale("VTA-MD-1", prodMarket, clients[0], 4, { canjeProgram: "MANDILES", redemptionRuleId: rule(4), bonus: "6 Avena + 2 Spaghetti", redemptionItems: { AVENA: 6, SPAGHETTI: 2 } }));
  assert(!result.ok && /MANDIL/.test(String(result.body.message)), `Se aceptó Mandiles sin Mandil: ${JSON.stringify(result.body)}`);
  // 2) Con Mandil: descuenta 6 Avena + 2 Spaghetti + 1 Mandil.
  await request("/app-storage/warehouses/ALM-MD-A/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ quantities: { MANDIL: 3 } }) });
  await request("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-MD-2", prodMarket, clients[0], 4, { canjeProgram: "MANDILES", redemptionRuleId: rule(4), bonus: "6 Avena + 2 Spaghetti + 1 Mandil", redemptionItems: { AVENA: 6, SPAGHETTI: 2, MANDIL: 1 } })] } }) });
  let stock = await stockOf("ALM-MD-A");
  assert(Number(stock.AVENA) === 94 && Number(stock.SPAGHETTI) === 48 && Number(stock.MANDIL) === 2, `Stock tras Mandiles: ${JSON.stringify(stock)}`);
  // 3) 1 plancha = 3 Avena + 1 Spaghetti.
  await request("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-MD-3", prodMarket, clients[0], 1, { canjeProgram: "MANDILES", redemptionRuleId: rule(1), bonus: "3 Avena + 1 Spaghetti", redemptionItems: { AVENA: 3, SPAGHETTI: 1 } })] } }) });
  stock = await stockOf("ALM-MD-A");
  assert(Number(stock.AVENA) === 91 && Number(stock.SPAGHETTI) === 47, `Stock tras 1 plancha: ${JSON.stringify(stock)}`);
  // 4) Mercado no habilitado (Progreso) -> rechazada aunque tenga Mandiles.
  result = await sync(planchaSale("VTA-MD-4", marketList[6], clients[1], 4, { canjeProgram: "MANDILES", redemptionRuleId: rule(4), bonus: "6 Avena + 2 Spaghetti + 1 Mandil", redemptionItems: { AVENA: 6, SPAGHETTI: 2, MANDIL: 1 } }));
  assert(!result.ok && /mercados habilitados/.test(String(result.body.message)), `Mandiles fuera de sus mercados: ${JSON.stringify(result.body)}`);

  // 5) Editar los mercados desde Dinámicas: sin mercados no se puede; agregar Progreso sí.
  const base = { ...mandiles };
  const noMarkets = await call("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ program: { ...base, zones: { mode: "MARKETS", list: [], markets: [] } }, config: cfg }) });
  assert(noMarkets.status === 400 && /mercado/.test(noMarkets.body.message), `Mandiles sin mercados: ${JSON.stringify(noMarkets)}`);
  const saved = await request("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ program: { ...base, zones: { mode: "MARKETS", list: [], markets: [...mandiles.zones.markets, "MKT-MD-PRGS"] } }, config: cfg }) });
  assert(saved.programs.find((program) => program.id === "MANDILES").zones.markets.includes("MKT-MD-PRGS"), "No se guardó el mercado nuevo");
  await request("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-MD-5", marketList[6], clients[1], 4, { canjeProgram: "MANDILES", redemptionRuleId: rule(4), bonus: "6 Avena + 2 Spaghetti + 1 Mandil", redemptionItems: { AVENA: 6, SPAGHETTI: 2, MANDIL: 1 } })] } }) });
  assert(Number((await stockOf("ALM-MD-C")).MANDIL) === 4, "Progreso habilitado no descontó el Mandil");

  // 6) Polos en Unicachi Sur: 10 planchas = 6 Spaghetti + 2 Polo; sin Polo se rechaza; Mandiles ahí no.
  const polosRules = (await pool.query("SELECT id,min_quantity,max_quantity FROM redemption_rules WHERE data->>'program'='POLOS' AND sale_mode='PLANCHAS' AND quantity_basis='PLANCHAS' AND cardinality(eligible_skus)=0 AND status='ACTIVO'")).rows;
  const polosRule = (n) => polosRules.find((r) => Number(r.min_quantity) <= n && (r.max_quantity === null || n <= Number(r.max_quantity))).id;
  result = await sync(planchaSale("VTA-MD-6", marketList[7], clients[2], 10, { canjeProgram: "POLOS", redemptionRuleId: polosRule(10), bonus: "6 Spaghetti", redemptionItems: { SPAGHETTI: 6 } }));
  assert(!result.ok && /POLO/.test(String(result.body.message)), `Polos sin Polo: ${JSON.stringify(result.body)}`);
  await request("/app-storage/warehouses/ALM-MD-C/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ quantities: { POLO: 5 } }) });
  await request("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-MD-7", marketList[7], clients[2], 10, { canjeProgram: "POLOS", redemptionRuleId: polosRule(10), bonus: "6 Spaghetti + 2 Polo Todinno", redemptionItems: { SPAGHETTI: 6, POLO: 2 } })] } }) });
  stock = await stockOf("ALM-MD-C");
  assert(Number(stock.POLO) === 3 && Number(stock.SPAGHETTI) === 42, `Stock tras Polos: ${JSON.stringify(stock)}`);
  result = await sync(planchaSale("VTA-MD-8", marketList[7], clients[2], 4, { canjeProgram: "MANDILES", redemptionRuleId: rule(4), bonus: "6 Avena + 2 Spaghetti + 1 Mandil", redemptionItems: { AVENA: 6, SPAGHETTI: 2, MANDIL: 1 } }));
  assert(!result.ok && /mercados habilitados/.test(String(result.body.message)), `Mandiles en Unicachi Sur: ${JSON.stringify(result.body)}`);

  // 6a) Doble clic en "Agregar elementos de canje": el mismo pedido (requestId) se registra una sola vez,
  //     aunque lleguen los dos a la vez.
  const polosBefore = Number((await stockOf("ALM-MD-C")).POLO || 0);
  const twice = { method: "POST", headers: adminHeaders, body: JSON.stringify({ quantities: { POLO: 25 }, requestId: "REQ-DOBLE-1" }) };
  const [first, second] = await Promise.all([call("/app-storage/warehouses/ALM-MD-C/recharge", twice), call("/app-storage/warehouses/ALM-MD-C/recharge", twice)]);
  assert(first.ok && second.ok, `Doble clic: ${first.status} ${second.status}`);
  assert(Number((await stockOf("ALM-MD-C")).POLO) === polosBefore + 25, `Doble clic sumó dos veces: ${polosBefore} -> ${(await stockOf("ALM-MD-C")).POLO}`);
  const recCount = await pool.query("SELECT count(*)::int AS n FROM warehouse_movements WHERE data->>'requestId'='REQ-DOBLE-1'");
  assert(recCount.rows[0].n === 1, `Movimientos del pedido: ${recCount.rows[0].n}`);
  // Otro pedido (otra carga real) sí suma.
  await request("/app-storage/warehouses/ALM-MD-C/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ quantities: { POLO: 25 }, requestId: "REQ-DOBLE-2" }) });
  assert(Number((await stockOf("ALM-MD-C")).POLO) === polosBefore + 50, "Una segunda carga real no sumó");

  // 6b) Stock inicial: agregar Polo no registra ajustes en los demás productos, aunque no se envíen.
  const beforeInitial = await stockOf("ALM-MD-A");
  await request("/app-storage/warehouses/ALM-MD-A/initial-stock", {
    method: "PUT",
    headers: adminHeaders,
    body: JSON.stringify({ quantities: { POLO: 10 }, note: "Ingreso de Polos" }),
  });
  const afterInitial = await stockOf("ALM-MD-A");
  // "Modificar stock inicial" registra la corrección (no cambia el saldo actual); los demás productos no reciben ajustes.
  for (const itemId of ["AVENA", "SPAGHETTI", "MANDIL", "BATEA"])
    assert(Number(afterInitial[itemId] || 0) === Number(beforeInitial[itemId] || 0), `Stock inicial movió ${itemId}: ${JSON.stringify(beforeInitial)} -> ${JSON.stringify(afterInitial)}`);
  const initialNow = await request("/app-storage/warehouses/ALM-MD-A/initial-stock", { headers: adminHeaders });
  assert(initialNow.quantities.AVENA === 100 && initialNow.quantities.SPAGHETTI === 50 && initialNow.quantities.POLO === 10, `Inicial registrado: ${JSON.stringify(initialNow.quantities)}`);
  const otherAdjustments = await pool.query("SELECT item_id FROM warehouse_movements WHERE warehouse_id='ALM-MD-A' AND kind='AJUSTE_STOCK_INICIAL' AND item_id<>'POLO'");
  assert(!otherAdjustments.rows.length, `Ajustes en otros productos: ${JSON.stringify(otherAdjustments.rows)}`);

  // 7) Color: al cambiar el de Tradicional antigua, Tradicional nueva (mismo grupo) toma el mismo.
  const latest = await request("/app-storage/canje-catalog");
  const trad = latest.programs.find((program) => program.id === "TRADICIONAL");
  const colored = await request("/app-storage/canje-programs", { method: "POST", headers: analystHeaders, body: JSON.stringify({ program: { ...trad, color: "#12ab34" }, config: latest.configs.TRADICIONAL }) });
  const colorOf = (id) => colored.programs.find((program) => program.id === id).color;
  assert(colorOf("TRADICIONAL") === "#12AB34" && colorOf("EXCEPCIONAL_BATEAS") === "#12AB34", `Color de grupo: ${colorOf("TRADICIONAL")} / ${colorOf("EXCEPCIONAL_BATEAS")}`);
  assert(colorOf("POLOS") === null, "Polos tomó un color que no era suyo");

  console.log("E2E MANDILES OK: mercados por nombre -> tabla -> Mandil obligatorio -> descuento -> fuera de sus mercados rechazada -> editar mercados · POLOS OK: mercados por nombre -> Polo obligatorio -> descuento");
} finally {
  await pool.end().catch(() => undefined);
  server?.kill("SIGTERM");
}
