// E2E Batea: en las versiones Nuevas la Batea es obligatoria (sin stock no se registra);
// en la Tradicional antigua el accesorio Mandil / Batea sigue siendo opcional según stock.
import { spawn } from "node:child_process";
import pg from "pg";

const { Pool } = pg;
const port = Number(process.env.E2E_BATEA_PORT || 8098);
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

const admin = { id: "USR-BT-ADMIN", dni: "99996661", name: "BT Admin", role: "ADMIN", status: "ACTIVO", password: "BT-admin-2026" };
const analyst = { id: "USR-BT-ANA", dni: "99996662", name: "BT Analista", role: "ANALISTA", status: "ACTIVO", password: "BT-ana-2026" };
const coordinator = { id: "USR-BT-COO", dni: "99996663", name: "BT Coordinador", role: "COORDINADOR", status: "ACTIVO", password: "BT-coo-2026" };
const promoter = { id: "USR-BT-PROM", dni: "99996664", name: "BT Promotor", role: "PROMOTOR PERMANENTE", status: "ACTIVO", password: "BT-prom-2026" };
const markets = [
  { id: "MKT-BT-AQP", name: "MERCADO SAN CAMILO", region: "AREQUIPA", department: "AREQUIPA", province: "AREQUIPA", district: "AREQUIPA", status: "ACTIVO", warehouseId: "ALM-BT-AQP" },
  { id: "MKT-BT-LIMA", name: "MERCADO BT LIMA", region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA", status: "ACTIVO", warehouseId: "ALM-BT-LIMA" },
];
const clients = markets.map((market, index) => ({
  id: `CLI-BT-${index}`, code: `BT00${index}`, name: `CLIENTE BT ${index}`, category: "MIXTO", marketId: market.id, status: "ACTIVO",
}));
const now = new Date().toISOString();
const products = [
  { sku: "BT-PLANCHA", product: "PANETON TODINNO BT", brand: "TODINNO", presentation: "CAJA", unitsPerPackage: 1, unitsPerPlancha: 6, unitPrice: 12, totalPrice: 12, status: "ACTIVO", updatedAt: now },
];
function planchaSale(id, market, client, planchas, extra) {
  return {
    id, promoterId: promoter.id, clientId: client.id, marketId: market.id,
    mode: "PLANCHAS", planchas, units: planchas * 6, amountSoles: planchas * 72,
    unitPrices: { "BT-PLANCHA": 12 },
    planchaLines: [{ sku: "BT-PLANCHA", product: "PANETON TODINNO BT", units: planchas * 6, unitPrice: 12, presentation: "CAJA" }],
    mix: { "PANETON TODINNO BT": planchas * 6 },
    finalClientName: "CLIENTE FINAL BT", redemptionCount: 1, planchaAccessory: "NINGUNO",
    receiptPhoto: "/api/bt-boleta.jpg", exchangePhoto: "/api/bt-canje.jpg",
    date: now, updatedAt: now, status: "PENDIENTE",
    ...extra,
  };
}

try {
  await waitForHealth();
  await pool.query("DELETE FROM warehouse_movements WHERE warehouse_id LIKE 'ALM-BT-%'");
  await pool.query("DELETE FROM warehouses WHERE id LIKE 'ALM-BT-%'");
  await pool.query("DELETE FROM sale_items WHERE sale_id LIKE 'VTA-BT-%'").catch(() => undefined);
  await pool.query("DELETE FROM sales WHERE id LIKE 'VTA-BT-%'");
  await pool.query("DELETE FROM warehouse_movements WHERE data->>'referenceId' LIKE 'SALE:VTA-BT-%'");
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
    ["ALM-BT-AQP", { region: "AREQUIPA", department: "AREQUIPA", province: "AREQUIPA", district: "AREQUIPA" }],
    ["ALM-BT-LIMA", { region: "LIMA", department: "LIMA", province: "LIMA", district: "LIMA" }],
  ])
    await request("/app-storage/warehouses", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ warehouse: { id, name: `ALMACEN ${id}`, ...location, status: "ACTIVO" } }),
    });

  const exb = await rulesOf("EXCEPCIONAL_BATEAS");
  const exbRule = (min) => exb.find((rule) => Number(rule.min_quantity) === min && rule.sale_mode === "PLANCHAS" && rule.accessory === "NINGUNO" && Number(rule.max_quantity) === min);
  const trad = await rulesOf("TRADICIONAL");
  const tradBatea10 = trad.find((rule) => Number(rule.min_quantity) === 10 && Number(rule.max_quantity) === 10 && rule.accessory === "BATEA");
  // Almacén de Lima SIN Batea
  await request("/app-storage/warehouses/ALM-BT-LIMA/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ initial: true, quantities: { AVENA: 100, SPAGHETTI: 50 } }) });
  const sync = (sale) => call("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [sale] } }) });

  // 1) Tradicional nueva 1 plancha = 1 Batea: la app anterior mandaba el texto "1 Batea" sin descontarla -> rechazada.
  let result = await sync(planchaSale("VTA-BT-1", markets[1], clients[1], 1, { canjeProgram: "EXCEPCIONAL_BATEAS", redemptionRuleId: exbRule(1).id, bonus: "1 Batea", redemptionItems: {} }));
  assert(!result.ok && String(result.body.message).includes("BATEA debe ser 1"), `Se aceptó Tradicional nueva sin Batea: ${JSON.stringify(result.body)}`);
  // 2) Con la Batea pero sin stock -> Stock insuficiente.
  result = await sync(planchaSale("VTA-BT-2", markets[1], clients[1], 1, { canjeProgram: "EXCEPCIONAL_BATEAS", redemptionRuleId: exbRule(1).id, bonus: "1 Batea", redemptionItems: { BATEA: 1 } }));
  assert(!result.ok && String(result.body.message).includes("Stock insuficiente de BATEA"), `Sin stock de Batea no se rechazó: ${JSON.stringify(result.body)}`);
  // El rechazo por regla de negocio es definitivo: 409 SYNC_REJECTED para que el celular deje de reintentar y muestre el motivo.
  assert(result.status === 409 && result.body.code === "SYNC_REJECTED", `Rechazo sin 409 SYNC_REJECTED: ${result.status} ${JSON.stringify(result.body)}`);
  // 3) 4 planchas sin la Batea (9 Avena + 2 Spaghetti) -> rechazada.
  result = await sync(planchaSale("VTA-BT-3", markets[1], clients[1], 4, { canjeProgram: "EXCEPCIONAL_BATEAS", redemptionRuleId: exbRule(4).id, bonus: "9 Avena + 2 Spaghetti", redemptionItems: { AVENA: 9, SPAGHETTI: 2 } }));
  assert(!result.ok && String(result.body.message).includes("BATEA debe ser 1"), `4 planchas sin Batea no se rechazó: ${JSON.stringify(result.body)}`);
  assert(Number((await stockOf("ALM-BT-LIMA")).AVENA) === 100, "Una venta rechazada descontó Avena.");
  // 4) Con Batea en el almacén: se descuenta completa.
  await request("/app-storage/warehouses/ALM-BT-LIMA/recharge", { method: "POST", headers: adminHeaders, body: JSON.stringify({ quantities: { BATEA: 2 } }) });
  await request("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-BT-4", markets[1], clients[1], 4, { canjeProgram: "EXCEPCIONAL_BATEAS", redemptionRuleId: exbRule(4).id, bonus: "9 Avena + 2 Spaghetti + 1 Batea", redemptionItems: { AVENA: 9, SPAGHETTI: 2, BATEA: 1 } })] } }) });
  let stock = await stockOf("ALM-BT-LIMA");
  assert(Number(stock.BATEA) === 1 && Number(stock.AVENA) === 91 && Number(stock.SPAGHETTI) === 48, `Stock tras venta con Batea: ${JSON.stringify(stock)}`);
  // 5) Tradicional antigua 10 planchas + Batea (accesorio): opcional según stock -> sin Batea se acepta.
  await request("/app-storage/sync", { method: "POST", body: JSON.stringify({ snapshot: { sales: [planchaSale("VTA-BT-5", markets[1], clients[1], 10, { canjeProgram: "TRADICIONAL", planchaAccessory: "BATEA", redemptionRuleId: tradBatea10.id, bonus: "30 Avena + 10 Spaghetti", redemptionItems: { AVENA: 30, SPAGHETTI: 10 } })] } }) });
  stock = await stockOf("ALM-BT-LIMA");
  assert(Number(stock.AVENA) === 61 && Number(stock.BATEA) === 1, `Tradicional antigua + Batea opcional: ${JSON.stringify(stock)}`);

  console.log("E2E BATEA OK: Nueva sin Batea rechazada -> sin stock rechazada -> con stock descuenta -> accesorio antiguo opcional");
} finally {
  await pool.end().catch(() => undefined);
  server.kill("SIGTERM");
}
