import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { pool } from "@workspace/db";
import { bumpDataVersion, cachedJson, cachedValue } from "../lib/read-cache";
import { issueSessionToken, sessionOf } from "../lib/session";
import { Router, type IRouter, type Request } from "express";
import {
  DEFAULT_CANJE_ITEMS,
  DEFAULT_CANJE_PROGRAMS,
  DEFAULT_PROGRAM_CONFIGS,
  DEFAULT_PROGRAM_MARKETS,
  DEFAULT_PROGRAM_MARKETS_VERSION,
  marketInDefaultList,
  DEFAULT_PROGRAM_ID,
  EMPTY_PROGRAM_CONFIG,
  NO_CANJE_PROGRAM_ID,
  RESERVED_STOCK_KEYS,
  canjeCode,
  cleanItems,
  computeCanjeFromConfig,
  deriveProgramConfig,
  describeItems,
  generateProgramRules,
  normalizeProgramConfig,
  normalizeProgramDef,
  programAvailability,
  programConfigErrors,
  ruleProgramId,
  sortedPrograms,
  type CanjeItemDef,
  type CanjeProgramDef,
  type CanjeRuleRow,
  type ProgramConfig,
} from "@workspace/canje";

const router: IRouter = Router();
// Catálogo de dinámicas y productos de canje en memoria (se recarga cada minuto o tras un cambio).
router.use(async (_req, _res, next) => {
  try {
    await refreshCanjeCatalog();
  } catch (error) {
    console.error("No se pudo cargar el catálogo de dinámicas", error);
  }
  next();
});
const scrypt = promisify(scryptCallback);
const campaignTimeZone = "America/Lima";
// El barrido cierra el día anterior de Lima y es idempotente. Correrlo cada 30 s
// repetía la misma consulta y transacción todo el día; cada 10 min sigue cubriendo
// marcaciones que sincronizan tarde sin cargar la base.
const automaticClosureIntervalMs = 10 * 60 * 1000;
// Antigüedad máxima de una lectura en caché si una escritura no pasó por este
// proceso. Las escrituras de la propia API la invalidan al instante.
const READ_CACHE_TTL_MS = 15_000;
// Productos de canje: vienen del módulo Dinámicas (tabla canje_items). Estas listas se actualizan
// en el mismo arreglo (sin reasignar) cada vez que se recarga el catálogo.
const redemptionItemIds: string[] = DEFAULT_CANJE_ITEMS.map((item) => item.id);
const warehouseStockItemIds: string[] = ["PANETON_900G", "PANETON_85G", ...redemptionItemIds];
const miniHalfPlanchaSkus = new Set([
  "TODINNITO-85",
  "MINI-COSTA-MINIONS-80",
  "MINI-COSTA-JURASSIC-80",
]);

function isMiniHalfPlanchaLine(line: StoredRecord) {
  const sku = value(line, "sku");
  if (miniHalfPlanchaSkus.has(sku)) return true;
  const normalized = `${sku} ${value(line, "product")}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  return (
    /TODINNITO\s*85(?:G|GR)?\b/.test(normalized) ||
    /MINI\s*COSTA\s*MINIONS\s*80(?:G|GR)?\b/.test(normalized) ||
    /MINI\s*COSTA\s*JURASSIC\s*80(?:G|GR)?\b/.test(normalized)
  );
}

type StoredRecord = Record<string, unknown>;
type QueryClient = {
  query: (
    text: string,
    values?: unknown[],
  ) => Promise<{ rows: Array<Record<string, unknown>> }>;
};
type CollectionName =
  | "markets"
  | "users"
  | "clients"
  | "sales"
  | "attendance"
  | "inventory"
  | "movements"
  | "assignments"
  | "closures"
  | "productPrices"
  | "categories";
type StorageSnapshot = Record<CollectionName, StoredRecord[]>;

const collectionConfig: Record<
  CollectionName,
  { table: string; key: string; column: string }
> = {
  markets: { table: "markets", key: "id", column: "id" },
  users: { table: "users", key: "dni", column: "dni" },
  clients: { table: "clients", key: "id", column: "id" },
  sales: { table: "sales", key: "id", column: "id" },
  attendance: { table: "attendance", key: "id", column: "id" },
  inventory: { table: "inventory", key: "marketId", column: "market_id" },
  movements: { table: "inventory_movements", key: "id", column: "id" },
  assignments: {
    table: "assignments",
    key: "promoterId",
    column: "promoter_id",
  },
  closures: { table: "session_closures", key: "id", column: "id" },
  productPrices: { table: "product_prices", key: "sku", column: "sku" },
  categories: { table: "client_categories", key: "id", column: "id" },
};

const operationalCollections = new Set<CollectionName>([
  "sales",
  "attendance",
  "movements",
  "closures",
]);

function emptySnapshot(): StorageSnapshot {
  return {
    markets: [],
    users: [],
    clients: [],
    sales: [],
    attendance: [],
    inventory: [],
    movements: [],
    assignments: [],
    closures: [],
    productPrices: [],
    categories: [],
  };
}

function value(record: StoredRecord, key: string) {
  return String(record[key] ?? "").trim();
}

function numeric(record: StoredRecord, key: string) {
  const result = Number(record[key]);
  return Number.isFinite(result) ? result : 0;
}

function normalizeLocationValue(input: unknown) {
  return String(input ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
}

// Ventas sin canje: zona Juliaca (provincia San Román) y zona Puno (provincia o
// distrito Puno). Todo lo demás registra canje según la Tabla Canjes.
// Debe coincidir con noCanjeZoneOf de la app (below-trade-panetones/src/App.tsx).
type NoCanjeZone = "JULIACA" | "PUNO" | "CLIENTE";
const JULIACA_DISTRICTS = new Set(["JULIACA"]);
const JULIACA_PROVINCES = new Set(["SAN ROMAN", "JULIACA"]);
const PUNO_DISTRICTS = new Set(["PUNO"]);
const PUNO_PROVINCES = new Set(["PUNO"]);
// Clientes sin canje (código compacto, sin espacios ni guiones). VEGA - BELAUNDE
// volvió a tener canje; se deja la lista por si se necesita otro cliente.
const NO_CANJE_CLIENT_KEYS: string[] = [];

function compactKey(text: unknown) {
  return normalizeLocationValue(text).replace(/[^A-Z0-9]/g, "");
}

function noCanjeLocationZone(location: {
  name?: unknown;
  province?: unknown;
  district?: unknown;
}): "JULIACA" | "PUNO" | null {
  const district = normalizeLocationValue(location.district);
  const province = normalizeLocationValue(location.province);
  const name = normalizeLocationValue(location.name);
  if (JULIACA_DISTRICTS.has(district) || JULIACA_PROVINCES.has(province) || name.includes("JULIACA"))
    return "JULIACA";
  if (PUNO_DISTRICTS.has(district) || PUNO_PROVINCES.has(province) || name.includes("PUNO"))
    return "PUNO";
  return null;
}

function isNoCanjeLocation(location: { name?: unknown; province?: unknown; district?: unknown }) {
  return noCanjeLocationZone(location) !== null;
}

function isNoCanjeClientData(client: StoredRecord | null | undefined) {
  if (!client) return false;
  const name = compactKey(client.name);
  return NO_CANJE_CLIENT_KEYS.some((key) => name.includes(key));
}

/** Zona sin canje de una venta, con el mercado y el cliente guardados en la base. */
async function saleNoCanjeZone(
  db: QueryClient,
  record: StoredRecord,
  marketData?: StoredRecord | null,
): Promise<NoCanjeZone | null> {
  let market = marketData;
  if (market === undefined) {
    const found = await db.query("SELECT data FROM markets WHERE id=$1 LIMIT 1", [value(record, "marketId")]);
    market = isRecord(found.rows[0]?.data) ? found.rows[0].data : null;
  }
  const zone = market
    ? noCanjeLocationZone(market)
    : noCanjeLocationZone({ name: record.marketName, province: record.marketProvince, district: record.marketDistrict });
  if (zone) return zone;
  const clientFound = await db.query("SELECT data FROM clients WHERE id=$1 LIMIT 1", [value(record, "clientId")]);
  const clientData = isRecord(clientFound.rows[0]?.data) ? clientFound.rows[0].data : null;
  if (isNoCanjeClientData(clientData) || isNoCanjeClientData({ name: record.clientName })) return "CLIENTE";
  return null;
}

/** Datos de un mercado (tabla markets). */
function isNoCanjeMarketData(record: StoredRecord) {
  return isNoCanjeLocation(record);
}

// Minis (Todinnito 85 g, Mini Costa Minions 80 g y Mini Costa Jurassic 80 g):
// - por unidad: sin canje;
// - por planchas (solo minis): 1/2 plancha (24 und) = 2 Avenas; 1 plancha o más
//   (48 und por plancha) = 4 Avenas fijas. Mezclas con otros productos: escala normal.
type CanjeExclusion = "MINI_UNIDAD" | "TACNA_MENOS_4" | "VENTA_SIN_CANJES";
const CANJE_EXCLUSION_MESSAGE: Record<CanjeExclusion, string> = {
  MINI_UNIDAD:
    "En ventas por unidad, Todinnito 85 g, Mini Costa Minions 80 g y Mini Costa Jurassic 80 g no llevan canje.",
  VENTA_SIN_CANJES: "La venta se registró como Venta sin canjes: solo la venta del Panetón, sin canje.",
  TACNA_MENOS_4:
    "Esta dinámica no aplica para esta cantidad en esta zona (ej. Tacna: versiones Nuevas desde 4 planchas). Usa la versión Antigua.",
};

const MINI_UNITS_PER_PLANCHA = 48;
const MINI_PLANCHA_AVENAS = 4;
/** SKU de referencia de un mini (las escalas usan estos códigos), aunque el catálogo use otro. */
function canonicalMiniSku(sku: string, product = "") {
  if (miniHalfPlanchaSkus.has(sku)) return sku;
  const normalized = `${sku} ${product}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  if (/TODINNITO\s*85(?:G|GR)?\b/.test(normalized)) return "TODINNITO-85";
  if (/MINI\s*COSTA\s*MINIONS\s*80(?:G|GR)?\b/.test(normalized)) return "MINI-COSTA-MINIONS-80";
  if (/MINI\s*COSTA\s*JURASSIC\s*80(?:G|GR)?\b/.test(normalized)) return "MINI-COSTA-JURASSIC-80";
  return sku;
}

async function catalogProductsBySku(db: QueryClient, skus: string[]) {
  const wanted = [...new Set(skus.map((sku) => sku.trim().toUpperCase()).filter(Boolean))];
  if (!wanted.length) return new Map<string, { product: string; unitsPerPlancha: number }>();
  const found = await db.query(
    "SELECT upper(sku) AS sku, product, data FROM product_prices WHERE upper(sku) = ANY($1::text[])",
    [wanted],
  );
  return new Map(
    found.rows.map((row) => {
      const data = isRecord(row.data) ? row.data : {};
      return [
        String(row.sku),
        {
          product: String(row.product || ""),
          // Los minis siempre van de 48 und por plancha, diga lo que diga el catálogo.
          unitsPerPlancha: isMiniHalfPlanchaLine({ sku: String(row.sku), product: String(row.product || "") })
            ? MINI_UNITS_PER_PLANCHA
            : Math.floor(Number(data.unitsPerPlancha) || 0),
        },
      ];
    }),
  );
}

async function isMiniLine(
  line: StoredRecord,
  catalog: Map<string, { product: string; unitsPerPlancha: number }>,
) {
  const sku = value(line, "sku");
  return (
    isMiniHalfPlanchaLine(line) ||
    isMiniHalfPlanchaLine({ sku, product: catalog.get(sku.toUpperCase())?.product || "" })
  );
}

/** Motivo por el que el producto de la venta no lleva canje, o null si sí lleva. */
async function productCanjeExclusion(
  db: QueryClient,
  record: StoredRecord,
): Promise<CanjeExclusion | null> {
  const mode = value(record, "mode");
  if (mode === "UNIDADES") {
    const prices = isRecord(record.unitPrices) ? record.unitPrices : {};
    const sku = String(Object.keys(prices)[0] || "").trim();
    if (!sku) return null;
    const catalog = await catalogProductsBySku(db, [sku]);
    return (await isMiniLine({ sku }, catalog)) ? "MINI_UNIDAD" : null;
  }
  return null;
}

// ---------------------------------------------------------------- Dinámicas de canje (módulo Dinámicas)
// Las dinámicas y los productos de canje se guardan en canje_programs / canje_items. La tabla de cada
// dinámica son sus filas en la Tabla Canjes (redemption_rules), que el módulo genera desde los bloques.
type CanjeProgram = string;
let canjePrograms: CanjeProgramDef[] = DEFAULT_CANJE_PROGRAMS.map((program) => ({ ...program }));
let canjeItemsCatalog: CanjeItemDef[] = DEFAULT_CANJE_ITEMS.map((item) => ({ ...item }));
let canjeProgramConfigs = new Map<string, ProgramConfig>();
let canjeCatalogLoadedAt = 0;
let canjeCatalogLoading: Promise<void> | null = null;
let canjeCatalogSeeded = false;
const CANJE_CATALOG_TTL_MS = 60_000;

function ruleRowFromDb(row: Record<string, unknown>): CanjeRuleRow {
  const data = isRecord(row.data) ? row.data : {};
  return {
    id: String(row.id || ""),
    code: String(row.code || ""),
    name: String(row.name || ""),
    saleMode: row.sale_mode === "UNIDADES" ? "UNIDADES" : "PLANCHAS",
    quantityBasis: row.quantity_basis === "UNITS" ? "UNITS" : "PLANCHAS",
    minQuantity: Number(row.min_quantity || 0),
    maxQuantity: row.max_quantity === null || row.max_quantity === undefined ? null : Number(row.max_quantity),
    minExclusive: Boolean(row.min_exclusive),
    repeatable: Boolean(row.repeatable),
    stepQuantity: row.step_quantity === null || row.step_quantity === undefined ? null : Number(row.step_quantity),
    eligibleSkus: Array.isArray(row.eligible_skus) ? row.eligible_skus.map((sku) => String(sku)) : [],
    accessory: row.accessory === "MANDIL" || row.accessory === "BATEA" ? row.accessory : "NINGUNO",
    items: isRecord(row.items) ? (row.items as Record<string, number>) : {},
    validFrom: row.valid_from ? new Date(String(row.valid_from)).toISOString() : null,
    validTo: row.valid_to ? new Date(String(row.valid_to)).toISOString() : null,
    priority: Number(row.priority || 0),
    status: row.status === "INACTIVO" ? "INACTIVO" : "ACTIVO",
    program: ruleProgramId({ data }),
  };
}
async function seedCanjeCatalog(client: QueryClient) {
  for (const item of DEFAULT_CANJE_ITEMS)
    await client.query(
      "INSERT INTO canje_items (id,data,updated_at) VALUES ($1,$2,now()) ON CONFLICT (id) DO NOTHING",
      [item.id, item],
    );
  for (const program of DEFAULT_CANJE_PROGRAMS) {
    // Dinámicas por mercado (Mandiles, Polos): sus mercados se buscan por nombre y almacén; luego se editan en Dinámicas.
    const marketGroups = DEFAULT_PROGRAM_MARKETS[program.id];
    const data = marketGroups
      ? {
          ...program,
          zones: { ...program.zones, markets: await defaultProgramMarketIds(client, marketGroups) },
          marketsVersion: DEFAULT_PROGRAM_MARKETS_VERSION,
        }
      : program;
    const inserted = await client.query(
      "INSERT INTO canje_programs (id,data,updated_at) VALUES ($1,$2,now()) ON CONFLICT (id) DO NOTHING RETURNING id",
      [program.id, data],
    );
    if (!marketGroups) continue;
    if (inserted.rows.length) {
      await seedProgramRules(client, program);
      continue;
    }
    // Ya existía: una sola vez por versión de la lista, se suman los mercados encontrados a los ya marcados.
    const current = await client.query("SELECT data FROM canje_programs WHERE id=$1", [program.id]);
    const stored = isRecord(current.rows[0]?.data) ? current.rows[0].data : {};
    if (Number(stored.marketsVersion) >= DEFAULT_PROGRAM_MARKETS_VERSION) continue;
    const zones = isRecord(stored.zones) ? stored.zones : {};
    const existing = Array.isArray(zones.markets) ? zones.markets.map(String) : [];
    const markets = [...new Set([...existing, ...(data.zones.markets || [])])];
    await client.query("UPDATE canje_programs SET data=$2, updated_at=now() WHERE id=$1", [
      program.id,
      { ...stored, zones: { ...zones, mode: "MARKETS", list: [], markets }, marketsVersion: DEFAULT_PROGRAM_MARKETS_VERSION },
    ]);
  }
}
/** Ids de los mercados activos de la lista de una dinámica por mercado (por nombre y almacén). */
async function defaultProgramMarketIds(
  client: QueryClient,
  groups: Parameters<typeof marketInDefaultList>[2],
): Promise<string[]> {
  const markets = await client.query("SELECT id,name,status,data FROM markets");
  const warehouses = await client.query("SELECT id,name,market_ids FROM warehouses");
  const warehouseOfMarket = new Map<string, string>();
  const warehouseNames = new Map<string, string>();
  for (const row of warehouses.rows) {
    warehouseNames.set(String(row.id), String(row.name || ""));
    for (const marketId of Array.isArray(row.market_ids) ? row.market_ids : []) warehouseOfMarket.set(String(marketId), String(row.name || ""));
  }
  return markets.rows
    .filter((row) => {
      const data = isRecord(row.data) ? row.data : {};
      if (String(row.status ?? value(data, "status")) === "INACTIVO") return false;
      const warehouseName = warehouseOfMarket.get(String(row.id)) || warehouseNames.get(value(data, "warehouseId")) || "";
      return marketInDefaultList(row.name ?? data.name, warehouseName, groups);
    })
    .map((row) => String(row.id));
}
/** Tabla Canjes de una dinámica de fábrica (solo si aún no tiene filas). */
async function seedProgramRules(client: QueryClient, program: CanjeProgramDef) {
  const existing = await client.query("SELECT 1 FROM redemption_rules WHERE data->>'program'=$1 LIMIT 1", [program.id]);
  if (existing.rows.length) return;
  const config = DEFAULT_PROGRAM_CONFIGS[program.id];
  if (!config) return;
  for (const rule of generateProgramRules(program, config, []))
    await client.query(
      `INSERT INTO redemption_rules
        (id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
         repeatable,step_quantity,eligible_skus,accessory,items,valid_from,valid_to,priority,status,data,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,null,null,$14,'ACTIVO',$15,now())
       ON CONFLICT (id) DO NOTHING`,
      [
        rule.id, rule.code, rule.name, rule.saleMode, rule.quantityBasis, rule.minQuantity, rule.maxQuantity, rule.minExclusive,
        rule.repeatable, rule.stepQuantity, rule.eligibleSkus, rule.accessory, rule.items, rule.priority,
        { program: program.id, description: rule.description, generated: true },
      ],
    );
}
async function loadCanjeCatalog() {
  if (!canjeCatalogSeeded) {
    await seedCanjeCatalog(pool as unknown as QueryClient);
    canjeCatalogSeeded = true;
  }
  const [itemsResult, programsResult, rulesResult] = await Promise.all([
    pool.query("SELECT id,data FROM canje_items"),
    pool.query("SELECT id,data FROM canje_programs"),
    pool.query(
      `SELECT id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,repeatable,
              step_quantity,eligible_skus,accessory,items,valid_from,valid_to,priority,status,data
       FROM redemption_rules`,
    ),
  ]);
  const items = itemsResult.rows
    .map((row) => {
      const data = isRecord(row.data) ? row.data : {};
      const id = canjeCode(row.id);
      return {
        id,
        name: value(data, "name") || id,
        status: value(data, "status") === "INACTIVO" ? "INACTIVO" : "ACTIVO",
        order: Number(data.order) || 100,
      } as CanjeItemDef;
    })
    .filter((item) => item.id && !RESERVED_STOCK_KEYS.has(item.id))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const programs = programsResult.rows
    .map((row) =>
      normalizeProgramDef(row.data, DEFAULT_CANJE_PROGRAMS.find((program) => program.id === row.id) || { id: String(row.id) }),
    )
    .filter((program): program is CanjeProgramDef => Boolean(program));
  const rules = rulesResult.rows.map(ruleRowFromDb);
  const configs = new Map<string, ProgramConfig>();
  for (const program of programs)
    configs.set(program.id, deriveProgramConfig(rules.filter((rule) => rule.program === program.id)));
  canjeItemsCatalog = items.length ? items : DEFAULT_CANJE_ITEMS.map((item) => ({ ...item }));
  // Mismo arreglo: lo usan muchas funciones de este archivo.
  redemptionItemIds.splice(0, redemptionItemIds.length, ...canjeItemsCatalog.map((item) => item.id));
  warehouseStockItemIds.splice(0, warehouseStockItemIds.length, "PANETON_900G", "PANETON_85G", ...redemptionItemIds);
  canjePrograms = programs.length ? sortedPrograms(programs) : DEFAULT_CANJE_PROGRAMS.map((program) => ({ ...program }));
  canjeProgramConfigs = configs;
  canjeCatalogLoadedAt = Date.now();
}
async function refreshCanjeCatalog(force = false) {
  if (!force && Date.now() - canjeCatalogLoadedAt < CANJE_CATALOG_TTL_MS) return;
  if (!canjeCatalogLoading)
    canjeCatalogLoading = loadCanjeCatalog().finally(() => {
      canjeCatalogLoading = null;
    });
  await canjeCatalogLoading;
}
function programById(id: string): CanjeProgramDef | null {
  return canjePrograms.find((program) => program.id === id) || null;
}
function programLabel(id: string): string {
  return programById(id)?.name || id;
}
/** "Tradicional antigua" / "Tradicional nueva": grupo + versión cuando la dinámica tiene versiones. */
function programFullLabel(id: string): string {
  const def = programById(id);
  if (!def) return id;
  if (!def.versionName || def.versionName.toLowerCase() === def.groupName.toLowerCase()) return def.name;
  return def.groupName && def.versionName ? `${def.groupName} ${def.versionName.replace(/\s*\(.*\)\s*/g, "").toLowerCase()}` : def.name;
}
function programConfigOf(id: string): ProgramConfig {
  return canjeProgramConfigs.get(id) || EMPTY_PROGRAM_CONFIG;
}
function itemNames(): Record<string, string> {
  return Object.fromEntries(canjeItemsCatalog.map((item) => [item.id, item.name]));
}
function normalizeCanjeProgram(raw: unknown): CanjeProgram {
  const id = canjeCode(raw);
  return id && programById(id) ? id : DEFAULT_PROGRAM_ID;
}
function canjeProgramOf(record: StoredRecord): CanjeProgram {
  return normalizeCanjeProgram(value(record, "canjeProgram"));
}
// Almacén y mercado de la venta (para zonas): el almacén por warehouseId o por warehouses.market_ids.
async function saleLocationContext(client: QueryClient, marketData: StoredRecord | null | undefined, marketId = "") {
  const warehouseId = marketData ? value(marketData, "warehouseId") : "";
  const id = marketId || (marketData ? value(marketData, "id") : "");
  let warehouse: StoredRecord | null = null;
  if (warehouseId || id) {
    const result = await client.query(
      "SELECT name, location, market_ids, data FROM warehouses WHERE id=$1 OR ($2 <> '' AND $2 = ANY(market_ids)) ORDER BY (id=$1) DESC LIMIT 1",
      [warehouseId, id],
    );
    const row = result.rows[0] as StoredRecord | undefined;
    if (row) {
      const data = isRecord(row.data) ? row.data : {};
      warehouse = { ...data, name: row.name ?? data.name, location: row.location, marketIds: row.market_ids ?? data.marketIds };
    }
  }
  return { warehouse, market: marketData ? { ...marketData, id: value(marketData, "id") || id } : id ? { id } : null };
}
/**
 * ¿La dinámica de la venta se puede usar aquí? (zona, vigencia, estado y mínimo de planchas por zona).
 * Devuelve "MINIMO" cuando solo falla el mínimo (ej. Tacna < 4 planchas): quien llama decide si quita el canje.
 */
async function assertCanjeProgramAllowed(
  client: QueryClient,
  sale: StoredRecord,
  marketData: StoredRecord | null | undefined,
  options: { checkDate: boolean },
): Promise<"MINIMO" | null> {
  const program = programById(canjeProgramOf(sale));
  if (!program || program.noCanje) return null;
  const { warehouse, market } = await saleLocationContext(client, marketData, value(sale, "marketId"));
  const date = new Date(value(sale, "date") || Date.now());
  const availability = programAvailability(program, {
    date: Number.isNaN(date.getTime()) ? new Date() : date,
    warehouse,
    market,
    mode: value(sale, "mode"),
    planchas: numeric(sale, "planchas"),
  });
  if (!availability.ok) {
    if (availability.reason === "ZONA") throw new SyncRejectedError(availability.message);
    if (availability.reason === "VIGENCIA" || availability.reason === "ESTADO") {
      if (options.checkDate)
        throw new SyncRejectedError(`${availability.message}${program.fallbackId ? ` Usa ${programLabel(program.fallbackId)}.` : ""}`);
    } else if (availability.reason === "MINIMO") return "MINIMO";
  }
  // Solo panetones grandes (ej. Leche): con unidades o minis la venta no lleva este canje.
  if (program.onlyLargePanetones && hasRedemptionConsumption(sale)) {
    const lines = Array.isArray(sale.planchaLines) ? sale.planchaLines.filter(isRecord) : [];
    if (value(sale, "mode") !== "PLANCHAS" || lines.some((line) => isMiniHalfPlanchaLine(line)))
      throw new SyncRejectedError(`${program.name}: solo aplica a planchas de Todinno, Costa o Pasqualino (mayor a 800 g).`);
  }
  return null;
}
// Multiplicador pedido (x1-x4) para ventas de 80 planchas o más; multiplica todo el canje.
function legacyCanjeMultiplier(record: StoredRecord, mode: string, planchas: number) {
  if (mode !== "PLANCHAS" || planchas < 80) return 1;
  if (programById(canjeProgramOf(record))?.multiplier === false) return 1;
  return Math.max(1, Math.min(4, Math.floor(numeric(record, "planchaMultiplier") || 1)));
}
/** Canje esperado por los bloques de la dinámica (cuando la venta no trae Escala de Canje). */
function expectedProgramCanje(record: StoredRecord, miniOnly: boolean): Record<string, number> {
  const mode = value(record, "mode");
  const planchas = numeric(record, "planchas");
  const expected = computeCanjeFromConfig(programConfigOf(canjeProgramOf(record)), {
    mode,
    units: numeric(record, "units"),
    planchas,
    miniOnly,
    accessory: value(record, "planchaAccessory"),
  });
  const factor = legacyCanjeMultiplier(record, mode, planchas);
  return Object.fromEntries(redemptionItemIds.map((itemId) => [itemId, (Number(expected[itemId]) || 0) * factor]));
}

// Escala de Unidades cuando la venta no trae una Escala de Canje (respaldo):
// 1 und = 1 Avena, 2 und = 2 Avenas, de 3 a 5 und = 2 Avenas.
function legacyUnitCanjeCount(units: number) {
  return units <= 2 ? units : 1;
}
function legacyUnitAvenas(units: number) {
  return units <= 2 ? units : 2;
}

function stripCanjeFromSale(
  record: StoredRecord,
  reason: NoCanjeZone | CanjeExclusion = "JULIACA",
): StoredRecord {
  const {
    bonus: _bonus,
    redemptionItems: _redemptionItems,
    suggestedRedemptionItems: _suggestedRedemptionItems,
    exchangePhoto: _exchangePhoto,
    finalClientName: _finalClientName,
    redemptionRuleId: _redemptionRuleId,
    redemptionRuleCode: _redemptionRuleCode,
    redemptionRuleName: _redemptionRuleName,
    redemptionRuleSnapshot: _redemptionRuleSnapshot,
    ...rest
  } = record;
  return {
    ...rest,
    redemptionCount: 0,
    planchaAccessory: value(record, "mode") === "PLANCHAS" ? "NINGUNO" : undefined,
    planchaMultiplier: value(record, "mode") === "PLANCHAS" ? 1 : undefined,
    ...(reason === "JULIACA" || reason === "PUNO" || reason === "CLIENTE"
      ? {
          // Nombre histórico de la marca: se conserva para reportes y ventas anteriores.
          punoWithoutCanje: true,
          noCanjeZone: reason === "CLIENTE" ? "CLIENTE VEGA - BELAUNDE" : reason,
        }
      : {
          noCanjeReason:
            reason === "TACNA_MENOS_4"
              ? "TACNA_MENOS_4_PLANCHAS"
              : reason === "VENTA_SIN_CANJES"
                ? "VENTA_SIN_CANJES"
                : "MINI_POR_UNIDAD",
        }),
  };
}

function enforceSaleWithoutCanje(
  record: StoredRecord,
  reason: NoCanjeZone | CanjeExclusion = "JULIACA",
) {
  const clean = stripCanjeFromSale(record, reason);
  delete record.bonus;
  delete record.redemptionItems;
  delete record.suggestedRedemptionItems;
  delete record.exchangePhoto;
  delete record.finalClientName;
  delete record.redemptionRuleId;
  delete record.redemptionRuleCode;
  delete record.redemptionRuleName;
  delete record.redemptionRuleSnapshot;
  Object.assign(record, clean);
}

/** Respaldo cuando el mercado no está en la base: ubicación copiada en la venta. */
function isNoCanjeSaleRecord(record: StoredRecord) {
  return isNoCanjeLocation({
    name: record.marketName,
    province: record.marketProvince,
    district: record.marketDistrict,
  });
}

function hasRedemptionConsumption(record: StoredRecord) {
  if (value(record, "bonus")) return true;
  const items = record.redemptionItems;
  if (!isRecord(items)) return false;
  return redemptionItemIds.some(
    (itemId) => Math.max(0, Number(items[itemId]) || 0) > 0,
  );
}

/**
 * Regla de negocio que rechaza un registro de forma definitiva (stock insuficiente, escala no vigente,
 * mercado sin almacén…). Reintentar no lo hará pasar: /sync responde 409 con el motivo para que el
 * celular deje de reenviarlo y se lo muestre al promotor. Cualquier otro error sigue siendo reintentable.
 */
export class SyncRejectedError extends Error {
  readonly code = "SYNC_REJECTED";
}

function requireFinalClientForCanje(record: StoredRecord) {
  if (hasRedemptionConsumption(record) && !value(record, "finalClientName")) {
    throw new SyncRejectedError(
      "Nombre Cliente Final es obligatorio cuando la venta tiene canje.",
    );
  }
}

function dateValue(record: StoredRecord) {
  const raw = value(record, "date");
  const date = raw ? new Date(raw) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function recordDate(record: StoredRecord) {
  const raw = record.updatedAt ?? record.date;
  if (raw == null || raw === "") return null;
  const parsed = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function saleItemDrafts(source: StoredRecord) {
  const mode = value(source, "mode");
  if (mode === "PLANCHAS" && Array.isArray(source.planchaLines)) {
    return source.planchaLines
      .filter(isRecord)
      .map((line, index) => ({
        lineNo: index + 1,
        sku: value(line, "sku"),
        quantity: numeric(line, "units"),
        unitPrice: numeric(line, "unitPrice"),
        presentation: value(line, "presentation") || null,
        raw: line,
      }))
      .filter((line) => line.sku && line.quantity > 0);
  }
  if (mode === "UNIDADES" && isRecord(source.unitPrices)) {
    const entries = Object.entries(source.unitPrices);
    if (!entries.length) return [];
    const [sku, rawPrice] = entries[0];
    const quantity = numeric(source, "units");
    return quantity > 0
      ? [{
          lineNo: 1,
          sku: String(sku || "").trim(),
          quantity,
          unitPrice: Number(rawPrice) || 0,
          presentation: value(source, "presentation") || null,
          raw: {
            sku,
            quantity,
            unitPrice: Number(rawPrice) || 0,
            presentation: value(source, "presentation") || undefined,
          },
        }]
      : [];
  }
  return [];
}

async function replaceSaleItems(
  client: QueryClient,
  saleId: string,
  source: StoredRecord,
  options: { allowLegacyWithoutSku?: boolean } = {},
) {
  const drafts = saleItemDrafts(source);
  if (!drafts.length) {
    if (options.allowLegacyWithoutSku) return;
    throw new Error(
      "La venta no contiene un SKU válido. Actualiza Marcas antes de registrar la venta.",
    );
  }
  const skuList = [...new Set(drafts.map((line) => line.sku))];
  const catalog = await client.query(
    "SELECT sku,product FROM product_prices WHERE sku = ANY($1::text[])",
    [skuList],
  );
  const catalogBySku = new Map(
    catalog.rows.map((row) => [String(row.sku), String(row.product || "")]),
  );
  const missing = skuList.filter((sku) => !catalogBySku.has(sku));
  if (missing.length) {
    if (options.allowLegacyWithoutSku) return;
    throw new Error(
      `SKU no encontrado en Marcas: ${missing.join(", ")}. No se modificó la venta.`,
    );
  }

  await client.query("DELETE FROM sale_items WHERE sale_id=$1", [saleId]);
  for (const line of drafts) {
    const amount = line.quantity * line.unitPrice;
    await client.query(
      `INSERT INTO sale_items
        (sale_id,line_no,sku,product_name,quantity,unit_price,amount_soles,mode,presentation,data,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`,
      [
        saleId,
        line.lineNo,
        line.sku,
        catalogBySku.get(line.sku) || "",
        line.quantity,
        line.unitPrice,
        amount,
        value(source, "mode"),
        line.presentation,
        line.raw,
      ],
    );
  }
}

function campaignDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: campaignTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value || "";
  return {
    day: `${part("year")}-${part("month")}-${part("day")}`,
    hour: Number(part("hour")),
    minute: Number(part("minute")),
  };
}

function previousCampaignDay(day: string) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function campaignDayBounds(day: string) {
  return {
    start: `${day}T00:00:00.000-05:00`,
    end: `${day}T23:59:59.999-05:00`,
    closureDate: `${day}T23:59:59.000-05:00`,
  };
}

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string) {
  const [salt, hex] = stored.split(":");
  if (!salt || !hex) return false;
  const expected = Buffer.from(hex, "hex");
  const actual = (await scrypt(password, salt, expected.length)) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// Contraseñas ya verificadas contra un hash concreto (huella SHA-256, nunca el
// texto plano). Evita repetir scrypt en cada sincronización del mismo usuario.
const verifiedPasswords = new Map<string, string>();
const passwordFingerprint = (password: string, stored: string) =>
  createHash("sha256").update(`${stored}\u0000${password}`).digest("hex");

async function passwordMatchesStored(password: string, stored: string) {
  if (!stored) return false;
  const fingerprint = passwordFingerprint(password, stored);
  if (verifiedPasswords.get(stored) === fingerprint) return true;
  const matches = await verifyPassword(password, stored);
  if (matches) {
    if (verifiedPasswords.size > 5000) verifiedPasswords.clear();
    verifiedPasswords.set(stored, fingerprint);
  }
  return matches;
}

function publicUser(record: StoredRecord) {
  const { password: _password, ...safe } = record;
  return safe;
}

function isRecord(value: unknown): value is StoredRecord {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/*
 * Alcance de datos por rol (según el pase de la petición):
 * - ADMIN, ANALISTA, SUPERVISOR, TRADE: todo (sin cambios).
 * - PROMOTOR (los tres tipos): sus propios registros y los catálogos de su trabajo.
 * - COORDINADOR: lo de los mercados que tiene asignados; solo lectura.
 * - CLIENTE: las ventas de su cliente; solo lectura.
 * Sin pase (modo aviso) se mantiene el comportamiento anterior.
 */
type DataScope =
  | { kind: "full" }
  | { kind: "promoter"; userId: string; dni: string; marketIds: Set<string>; clientIds: Set<string> }
  | { kind: "coordinator"; userId: string; dni: string; marketIds: Set<string> }
  | { kind: "client"; userId: string; dni: string; clientRef: string };

const promoterRoleSet = new Set(["PROMOTOR", "PROMOTOR PERMANENTE", "PROMOTOR ROTATIVO"]);

async function dataScopeFor(req: Request): Promise<DataScope> {
  const session = sessionOf(req);
  if (!session) return { kind: "full" };
  const role = session.role.toUpperCase();
  if (promoterRoleSet.has(role) || role === "COORDINADOR") {
    const assignment = await pool.query(
      "SELECT market_ids,client_ids FROM assignments WHERE promoter_id=$1 OR (promoter_dni<>'' AND promoter_dni=$2) LIMIT 1",
      [session.id, session.dni],
    );
    const row = assignment.rows[0];
    const assignedMarkets = row && Array.isArray(row.market_ids) ? row.market_ids.map(String) : [];
    const fallbackMarket = value(session.data, "marketId");
    const marketIds = new Set<string>(
      assignedMarkets.length ? assignedMarkets : fallbackMarket ? [fallbackMarket] : [],
    );
    if (role === "COORDINADOR")
      return { kind: "coordinator", userId: session.id, dni: session.dni, marketIds };
    const clientIds = new Set<string>(
      row && Array.isArray(row.client_ids) ? row.client_ids.map(String) : [],
    );
    return { kind: "promoter", userId: session.id, dni: session.dni, marketIds, clientIds };
  }
  if (role === "CLIENTE")
    return {
      kind: "client",
      userId: session.id,
      dni: session.dni,
      clientRef: value(session.data, "clientId"),
    };
  return { kind: "full" };
}

function scopeName(scope: DataScope) {
  return scope.kind === "full" ? null : scope.kind;
}

/** Filtra un snapshot (o parte de él) al alcance del rol. No modifica el original. */
function scopeSnapshot(
  scope: DataScope,
  snapshot: Partial<StorageSnapshot>,
): Partial<StorageSnapshot> {
  if (scope.kind === "full") return snapshot;
  const list = (name: CollectionName) =>
    Array.isArray(snapshot[name]) ? (snapshot[name] as StoredRecord[]) : [];
  const has = (name: CollectionName) => Array.isArray(snapshot[name]);
  const out: Partial<StorageSnapshot> = {};
  const put = (name: CollectionName, rows: StoredRecord[]) => {
    if (has(name)) out[name] = rows;
  };
  const isSelfUser = (user: StoredRecord) =>
    value(user, "id") === scope.userId || (scope.dni !== "" && value(user, "dni") === scope.dni);
  // Catálogos de referencia que todos los roles necesitan para mostrar nombres y precios.
  put("markets", list("markets"));
  put("productPrices", list("productPrices"));
  put("categories", list("categories"));

  if (scope.kind === "promoter") {
    const own = (record: StoredRecord) =>
      value(record, "promoterId") === scope.userId ||
      (scope.dni !== "" && value(record, "promoterDni") === scope.dni);
    const sales = list("sales").filter(own);
    const attendance = list("attendance").filter(own);
    const movements = list("movements").filter(
      (record) => own(record) || value(record, "actorId") === scope.userId,
    );
    const closures = list("closures").filter(own);
    const referencedClients = new Set(
      [...sales, ...attendance, ...closures].map((record) => value(record, "clientId")),
    );
    put("sales", sales);
    put("attendance", attendance);
    put("movements", movements);
    put("closures", closures);
    put("clients", list("clients").filter((client) =>
      scope.marketIds.has(value(client, "marketId")) ||
      scope.clientIds.has(value(client, "id")) ||
      referencedClients.has(value(client, "id"))));
    put("users", list("users").filter(isSelfUser));
    put("assignments", list("assignments").filter(own));
    put("inventory", list("inventory").filter((row) => scope.marketIds.has(value(row, "marketId"))));
    return out;
  }

  if (scope.kind === "coordinator") {
    const inMarkets = (record: StoredRecord) => scope.marketIds.has(value(record, "marketId"));
    const assignments = list("assignments");
    const marketsByPerson = new Map<string, string[]>();
    for (const assignment of assignments) {
      const ids = Array.isArray(assignment.marketIds) ? assignment.marketIds.map(String) : [];
      if (value(assignment, "promoterId")) marketsByPerson.set(value(assignment, "promoterId"), ids);
      if (value(assignment, "promoterDni")) marketsByPerson.set(`dni:${value(assignment, "promoterDni")}`, ids);
    }
    const userMarkets = (user: StoredRecord) => {
      const assigned =
        marketsByPerson.get(value(user, "id")) || marketsByPerson.get(`dni:${value(user, "dni")}`);
      if (assigned?.length) return assigned;
      return value(user, "marketId") ? [value(user, "marketId")] : [];
    };
    put("sales", list("sales").filter(inMarkets));
    put("attendance", list("attendance").filter(inMarkets));
    put("movements", list("movements").filter(inMarkets));
    put("closures", list("closures").filter(inMarkets));
    put("inventory", list("inventory").filter(inMarkets));
    put("clients", list("clients").filter(inMarkets));
    put("users", list("users").filter((user) =>
      isSelfUser(user) || userMarkets(user).some((id) => scope.marketIds.has(id))));
    put("assignments", assignments.filter((assignment) =>
      value(assignment, "promoterId") === scope.userId ||
      (Array.isArray(assignment.marketIds) &&
        assignment.marketIds.some((id) => scope.marketIds.has(String(id))))));
    return out;
  }

  // CLIENTE: su cliente (por id o código) y sus ventas.
  const ref = scope.clientRef;
  const clients = ref
    ? list("clients").filter((client) => value(client, "id") === ref || value(client, "code") === ref)
    : [];
  const clientIds = new Set(clients.map((client) => value(client, "id")));
  put("clients", clients);
  put("sales", list("sales").filter((sale) => clientIds.has(value(sale, "clientId"))));
  put("users", list("users").filter(isSelfUser));
  for (const name of ["attendance", "movements", "closures", "inventory", "assignments"] as CollectionName[])
    put(name, []);
  return out;
}

/** Qué puede escribir cada rol por /sync. Devuelve un mensaje si no se permite. */
function writeScopeError(scope: DataScope, incoming: Partial<StorageSnapshot>) {
  if (scope.kind === "full") return null;
  const nonEmpty = (Object.keys(incoming) as CollectionName[]).filter(
    (name) => Array.isArray(incoming[name]) && incoming[name]!.length > 0,
  );
  if (!nonEmpty.length) return null;
  if (scope.kind === "coordinator" || scope.kind === "client")
    return "Tu rol solo permite consultar información.";
  const allowed = new Set<CollectionName>(["sales", "attendance", "movements", "closures"]);
  const notAllowed = nonEmpty.filter((name) => !allowed.has(name));
  if (notAllowed.length)
    return "Solo puedes enviar tus propias ventas y marcaciones.";
  const own = (record: StoredRecord) =>
    value(record, "promoterId") === scope.userId ||
    (!value(record, "promoterId") && scope.dni !== "" && value(record, "promoterDni") === scope.dni) ||
    (!value(record, "promoterId") && value(record, "actorId") === scope.userId);
  for (const name of nonEmpty) {
    for (const record of incoming[name]!) {
      if (isRecord(record) && !own(record))
        return "Este registro pertenece a otro promotor; se enviará cuando esa persona ingrese.";
    }
  }
  return null;
}

async function lockInventoryLedger(client: QueryClient) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('inventory_ledger',0))",
  );
}

async function lockAndValidateCatalogRevision(
  client: QueryClient,
  incomingRevision: string | null,
) {
  await client.query(
    "SELECT pg_advisory_xact_lock_shared(hashtextextended('catalog_revision',0))",
  );
  const currentRevision = await readCatalogRevision(client);
  return !currentRevision || incomingRevision === currentRevision;
}

async function readCatalogRevision(
  client: QueryClient = pool as unknown as QueryClient,
) {
  const result = await client.query(
    "SELECT value FROM app_metadata WHERE key=$1",
    ["catalog_revision"],
  );
  return value(result.rows[0] || {}, "value") || null;
}

// El stock personal/promotor se conserva solo como dato histórico dentro de users.data.
// El saldo operativo se administra exclusivamente en warehouses.stock.

function canjeSnapshot(snapshot: StorageSnapshot) {
  return [
    ...snapshot.movements
      .filter((movement) => value(movement, "kind") === "CANJE")
      .map((movement) => ({
        ...movement,
        source: "movement",
        canjeId: value(movement, "id"),
      })),
    ...snapshot.sales
      .filter((sale) => value(sale, "mode") === "CANJE")
      .map((sale) => ({ ...sale, source: "sale", canjeId: value(sale, "id") })),
  ].sort(
    (first, second) =>
      recordDate(second)?.localeCompare(recordDate(first) || "") || 0,
  );
}

async function readSnapshot(
  client: QueryClient = pool as unknown as QueryClient,
) {
  const snapshot = emptySnapshot();
  for (const name of Object.keys(collectionConfig) as CollectionName[]) {
    const { table } = collectionConfig[name];
    const orderBy =
      name === "attendance"
        ? "event_date DESC, created_at DESC"
        : name === "closures"
          ? "closure_date DESC, created_at DESC"
          : "created_at";
    const select =
      operationalCollections.has(name)
        ? `SELECT data,status FROM ${table} ORDER BY ${orderBy}`
        : `SELECT data FROM ${table} ORDER BY ${orderBy}`;
    const result = await client.query(select);
    snapshot[name] = result.rows.map((row) => {
      const data = row.data as StoredRecord;
      if (name === "users") return publicUser(data);
      if (operationalCollections.has(name))
        return {
          ...data,
          status: String(row.status || data.status || "SINCRONIZADA"),
        };
      return data;
    });
  }
  return snapshot;
}

async function createAutomaticClosuresForDay(day: string) {
  const bounds = campaignDayBounds(day);
  const client = await pool.connect();
  let created = 0;
  try {
    await client.query("BEGIN");
    const lock = await client.query(
      "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked",
      [`automatic_closures:${day}`],
    );
    if (!lock.rows[0]?.locked) {
      await client.query("ROLLBACK");
      return 0;
    }
    const openPromoters = await client.query(
      `SELECT latest.*,users.data AS user_data FROM (
         SELECT DISTINCT ON (promoter_id,market_id)
           id,promoter_id,market_id,client_id,event_type
         FROM attendance
         WHERE event_date >= $1::timestamptz AND event_date <= $2::timestamptz
         ORDER BY promoter_id,market_id,event_date DESC,created_at DESC
       ) latest
       JOIN users ON users.id=latest.promoter_id
       WHERE latest.event_type='ENTRADA'`,
      [bounds.start, bounds.end],
    );
    for (const row of openPromoters.rows) {
      const promoterId = String(row.promoter_id || "");
      const marketId = String(row.market_id || "");
      if (!promoterId || !marketId) continue;
      const userData = isRecord(row.user_data) ? row.user_data : {};
      const closure: StoredRecord = {
        id: `CIERRE-AUTO-${day}-${promoterId}-${row.client_id}`,
        promoterId,
        promoterRole: value(userData, "role") || undefined,
        promoterRoleLabel:
          value(userData, "roleLabel") || value(userData, "role") || undefined,
        marketId,
        clientId: row.client_id ? String(row.client_id) : undefined,
        tastingUsed: 0,
        leads: 0,
        automatic: true,
        closureType: "AUTOMATICO",
        evidence: `Cierre automático generado por el sistema a las 23:59:59 (hora de Lima) por falta de cierre manual del ${day}.`,
        date: new Date(bounds.closureDate).toISOString(),
        status: "SINCRONIZADA",
      };
      await upsertRecord(client as unknown as QueryClient, "attendance", {
        ...closure,
        id: `MAR-AUTO-${day}-${row.id}`,
        type: "SALIDA",
        automatic: true,
      });
      await upsertRecord(client as unknown as QueryClient, "closures", closure);
      // Degustación declarada en la Entrada del día: se suma al cierre automático.
      const declaredAtEntry = await linkEntryTastingToClosure(
        client as unknown as QueryClient, String(closure.id), promoterId, marketId, String(closure.date),
      );
      if (declaredAtEntry.size)
        await recalculateDegustacionClosure(client as unknown as QueryClient, promoterId, marketId, String(closure.date));
      created += 1;
    }
    await client.query("COMMIT");
    if (created) bumpDataVersion();
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(`Unable to create automatic closures for ${day}`, error);
  } finally {
    client.release();
  }
  return created;
}

async function runAutomaticClosureSweep() {
  const current = campaignDateParts();
  const previousDay = previousCampaignDay(current.day);
  // Only close completed Lima days. Rechecking also catches late synchronization;
  // the generated SALIDA becomes the latest event, making this idempotent.
  await createAutomaticClosuresForDay(previousDay);
}

const automaticClosureTimer = setInterval(() => {
  void runAutomaticClosureSweep();
}, automaticClosureIntervalMs);
automaticClosureTimer.unref();
setTimeout(() => void runAutomaticClosureSweep(), 1_000).unref();


function saleIdFromCanjeMovement(record: StoredRecord) {
  const id = value(record, "id");
  const rawMatch = id.match(/^CAN-(.+)-([A-Z0-9_]+)$/);
  const match = rawMatch && redemptionItemIds.includes(rawMatch[2]) ? rawMatch : null;
  return match?.[1] || null;
}

function isLegacyMarketInventoryMovement(record: StoredRecord) {
  const kind = value(record, "kind");
  return (
    ["AJUSTE_DEGUSTACION", "AJUSTE_CANJES", "DEGUSTACION", "CANJE"].includes(
      kind,
    ) && !value(record, "promoterId")
  );
}

function movementItemQuantity(record: StoredRecord, itemId: string) {
  const quantity = numeric(record, "quantity");
  const components = isRecord(record.canjeComponents)
    ? record.canjeComponents
    : null;
  if (components) return (Number(components[itemId]) || 0) * quantity;
  return value(record, "itemId") === itemId ? quantity : 0;
}

// inventory e inventory_movements se conservan para trazabilidad histórica.
// Ninguna reconciliación de saldo operativo se ejecuta contra esas tablas.

async function upsertRecord(
  client: QueryClient,
  name: CollectionName,
  source: StoredRecord,
) {
  const config = collectionConfig[name];
  const key = value(source, config.key);
  if (!key) return;
  const normalized: StoredRecord = operationalCollections.has(name)
    ? { ...source, status: "SINCRONIZADA" }
    : { ...source };
  if (name === "users") delete normalized.password;
  const updated = recordDate(source);

  if (name === "markets") {
    await client.query(
      `INSERT INTO markets (id,name,region,department,province,district,status,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,region=EXCLUDED.region,department=EXCLUDED.department,
       province=EXCLUDED.province,district=EXCLUDED.district,status=EXCLUDED.status,data=EXCLUDED.data,
       record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE (markets.name,markets.region,markets.department,markets.province,markets.district,markets.status,markets.data,markets.record_updated_at)
         IS DISTINCT FROM (EXCLUDED.name,EXCLUDED.region,EXCLUDED.department,EXCLUDED.province,EXCLUDED.district,EXCLUDED.status,EXCLUDED.data,EXCLUDED.record_updated_at)`,
      [
        key,
        value(source, "name"),
        value(source, "region") || null,
        value(source, "department") || null,
        value(source, "province") || null,
        value(source, "district") || null,
        value(source, "status") || "ACTIVO",
        normalized,
        updated,
      ],
    );
  } else if (name === "users") {
    const password = value(source, "password");
    const existingByDni = await client.query(
      "SELECT id,data,password_hash FROM users WHERE dni=$1 LIMIT 1",
      [key],
    );
    // Solo se genera un hash nuevo si la contraseña cambió. Reenviar el mismo
    // usuario ya no recalcula scrypt ni reescribe la fila.
    const storedHash = existingByDni.rows[0]?.password_hash
      ? String(existingByDni.rows[0].password_hash)
      : "";
    const passwordHash =
      password && !(await passwordMatchesStored(password, storedHash))
        ? await hashPassword(password)
        : null;
    let userId = value(source, "id") || key;
    if (existingByDni.rows[0]?.id) {
      userId = String(existingByDni.rows[0].id);
    } else {
      const existingById = await client.query(
        "SELECT id FROM users WHERE id=$1 LIMIT 1",
        [userId],
      );
      if (existingById.rows[0]?.id) userId = `USR-${key}`;
    }
    const existingUserData = isRecord(existingByDni.rows[0]?.data)
      ? (existingByDni.rows[0].data as StoredRecord)
      : {};
    const remainsArchived =
      (existingUserData.catalogArchived === true ||
        existingUserData.sheetArchived === true) &&
      source.catalogArchived !== false &&
      source.sheetArchived !== false;
    const userData = remainsArchived
      ? {
          ...normalized,
          id: userId,
          status: "INACTIVO",
          catalogArchived: true,
          catalogArchivedAt:
            existingUserData.catalogArchivedAt ||
            existingUserData.sheetArchivedAt,
        }
      : { ...normalized, id: userId, catalogArchived: false };
    await client.query(
      `INSERT INTO users (id,dni,name,role,status,password_hash,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (dni) DO UPDATE SET name=EXCLUDED.name,role=EXCLUDED.role,status=EXCLUDED.status,
       password_hash=COALESCE(EXCLUDED.password_hash,users.password_hash),data=EXCLUDED.data,
       record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE EXCLUDED.password_hash IS NOT NULL
          OR (users.name,users.role,users.status,users.data,users.record_updated_at)
             IS DISTINCT FROM (EXCLUDED.name,EXCLUDED.role,EXCLUDED.status,EXCLUDED.data,EXCLUDED.record_updated_at)`,
      [
        userId,
        key,
        value(userData, "name"),
        value(userData, "role"),
        value(userData, "status") || "ACTIVO",
        passwordHash,
        userData,
        updated,
      ],
    );
  } else if (name === "clients") {
    await client.query(
      `INSERT INTO clients (id,code,name,market_id,status,data,record_updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE SET code=EXCLUDED.code,name=EXCLUDED.name,market_id=EXCLUDED.market_id,
       status=EXCLUDED.status,data=EXCLUDED.data,record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE (clients.code,clients.name,clients.market_id,clients.status,clients.data,clients.record_updated_at)
         IS DISTINCT FROM (EXCLUDED.code,EXCLUDED.name,EXCLUDED.market_id,EXCLUDED.status,EXCLUDED.data,EXCLUDED.record_updated_at)`,
      [
        key,
        value(source, "code") || key,
        value(source, "name"),
        value(source, "marketId"),
        value(source, "status") || "ACTIVO",
        normalized,
        updated,
      ],
    );
  } else if (name === "sales") {
    const written = await client.query(
      `INSERT INTO sales (id,promoter_id,client_id,market_id,mode,units,amount_soles,weight_kg,sale_date,status,receipt_photo,exchange_photo,redemption_rule_id,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (id) DO UPDATE SET receipt_photo=EXCLUDED.receipt_photo,exchange_photo=EXCLUDED.exchange_photo,
       redemption_rule_id=EXCLUDED.redemption_rule_id,status=EXCLUDED.status,data=EXCLUDED.data,
       record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE (sales.record_updated_at IS NULL OR EXCLUDED.record_updated_at >= sales.record_updated_at)
         AND (sales.receipt_photo,sales.exchange_photo,sales.redemption_rule_id,sales.status,sales.data,sales.record_updated_at)
             IS DISTINCT FROM (EXCLUDED.receipt_photo,EXCLUDED.exchange_photo,EXCLUDED.redemption_rule_id,EXCLUDED.status,EXCLUDED.data,EXCLUDED.record_updated_at)
       RETURNING id`,
      [
        key,
        value(source, "promoterId"),
        value(source, "clientId"),
        value(source, "marketId"),
        value(source, "mode"),
        numeric(source, "units"),
        numeric(source, "amountSoles"),
        source.weightKg == null ? null : numeric(source, "weightKg"),
        dateValue(source),
        "SINCRONIZADA",
        value(source, "receiptPhoto") || null,
        value(source, "exchangePhoto") || null,
        value(source, "redemptionRuleId") || null,
        normalized,
        updated,
      ],
    );
    // Las líneas se reconstruyen solo si la venta se insertó o realmente cambió.
    // Antes se borraban y reinsertaban en cada reenvío, incluso cuando la venta
    // entrante era más antigua que la guardada. Si una venta existente no tiene
    // líneas (histórico), se completan igual que antes.
    const saleChanged = written.rows.length > 0;
    const hasItems = saleChanged
      ? true
      : (await client.query("SELECT 1 FROM sale_items WHERE sale_id=$1 LIMIT 1", [key])).rows.length > 0;
    if (saleChanged || !hasItems) await replaceSaleItems(client, key, normalized);
  } else if (name === "attendance") {
    await client.query(
      `INSERT INTO attendance (id,promoter_id,client_id,market_id,event_type,event_date,status,photo,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET photo=EXCLUDED.photo,status=EXCLUDED.status,data=EXCLUDED.data,
       record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE (attendance.photo,attendance.status,attendance.data,attendance.record_updated_at)
         IS DISTINCT FROM (EXCLUDED.photo,EXCLUDED.status,EXCLUDED.data,EXCLUDED.record_updated_at)`,
      [
        key,
        value(source, "promoterId"),
        value(source, "clientId"),
        value(source, "marketId"),
        value(source, "type"),
        dateValue(source),
        "SINCRONIZADA",
        value(source, "photo") || null,
        normalized,
        updated,
      ],
    );
  } else if (name === "inventory") {
    await client.query(
      `INSERT INTO inventory (market_id,tasting_stock,redemption_stock,data,record_updated_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (market_id) DO UPDATE SET tasting_stock=EXCLUDED.tasting_stock,redemption_stock=EXCLUDED.redemption_stock,
       data=EXCLUDED.data,record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE (inventory.tasting_stock,inventory.redemption_stock,inventory.data,inventory.record_updated_at)
         IS DISTINCT FROM (EXCLUDED.tasting_stock,EXCLUDED.redemption_stock,EXCLUDED.data,EXCLUDED.record_updated_at)`,
      [
        key,
        numeric(source, "tastingStock"),
        source.redemptionStock ?? {},
        normalized,
        updated,
      ],
    );
  } else if (name === "movements") {
    await client.query(
      `INSERT INTO inventory_movements (id,market_id,kind,item_id,quantity,actor_id,movement_date,status,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET status=EXCLUDED.status,data=EXCLUDED.data,
       record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE (inventory_movements.kind <> 'DEGUSTACION'
          OR inventory_movements.record_updated_at <= EXCLUDED.record_updated_at)
         AND (inventory_movements.status,inventory_movements.data,inventory_movements.record_updated_at)
             IS DISTINCT FROM (EXCLUDED.status,EXCLUDED.data,EXCLUDED.record_updated_at)`,
      [
        key,
        value(source, "marketId"),
        value(source, "kind"),
        value(source, "itemId") || null,
        numeric(source, "quantity"),
        value(source, "actorId"),
        dateValue(source),
        "SINCRONIZADA",
        normalized,
        updated,
      ],
    );
  } else if (name === "assignments") {
    await client.query(
      `INSERT INTO assignments (promoter_id,promoter_dni,market_ids,client_ids,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (promoter_id) DO UPDATE SET promoter_dni=EXCLUDED.promoter_dni,market_ids=EXCLUDED.market_ids,
       client_ids=EXCLUDED.client_ids,data=EXCLUDED.data,record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE assignments.record_updated_at <= EXCLUDED.record_updated_at
         AND (assignments.promoter_dni,assignments.market_ids,assignments.client_ids,assignments.data)
             IS DISTINCT FROM (EXCLUDED.promoter_dni,EXCLUDED.market_ids,EXCLUDED.client_ids,EXCLUDED.data)`,
      [
        key,
        value(source, "promoterDni") || null,
        Array.isArray(source.marketIds) ? source.marketIds : [],
        Array.isArray(source.clientIds) ? source.clientIds : [],
        normalized,
        updated ?? new Date().toISOString(),
      ],
    );
  } else if (name === "closures") {
    await client.query(
      `INSERT INTO session_closures (id,promoter_id,market_id,client_id,tasting_used,leads,closure_date,status,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO NOTHING`,
      [
        key,
        value(source, "promoterId"),
        value(source, "marketId"),
        value(source, "clientId") || null,
        numeric(source, "tastingUsed"),
        numeric(source, "leads"),
        dateValue(source),
        "SINCRONIZADA",
        normalized,
        updated,
      ],
    );
  } else if (name === "productPrices") {
    await client.query(
      `INSERT INTO product_prices (sku,product,units_per_package,unit_price,total_price,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (sku) DO UPDATE SET product=EXCLUDED.product,units_per_package=EXCLUDED.units_per_package,
       unit_price=EXCLUDED.unit_price,total_price=EXCLUDED.total_price,data=EXCLUDED.data,
       record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE (product_prices.product,product_prices.units_per_package,product_prices.unit_price,product_prices.total_price,product_prices.data)
         IS DISTINCT FROM (EXCLUDED.product,EXCLUDED.units_per_package,EXCLUDED.unit_price,EXCLUDED.total_price,EXCLUDED.data)`,
      [
        key,
        value(source, "product") || key,
        numeric(source, "unitsPerPackage"),
        numeric(source, "unitPrice"),
        numeric(source, "totalPrice"),
        normalized,
        updated ?? new Date().toISOString(),
      ],
    );
  } else if (name === "categories") {
    await client.query(
      `INSERT INTO client_categories (id,name,status,data,record_updated_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,status=EXCLUDED.status,data=EXCLUDED.data,
       record_updated_at=EXCLUDED.record_updated_at,updated_at=now()
       WHERE (client_categories.name,client_categories.status,client_categories.data)
         IS DISTINCT FROM (EXCLUDED.name,EXCLUDED.status,EXCLUDED.data)`,
      [
        key,
        value(source, "name") || key,
        value(source, "status") === "INACTIVO" ? "INACTIVO" : "ACTIVO",
        normalized,
        updated ?? new Date().toISOString(),
      ],
    );
  }
}

async function validateNewAttendance(
  db: QueryClient,
  record: StoredRecord,
) {
  const promoterId = value(record, "promoterId");
  const clientId = value(record, "clientId");
  const marketId = value(record, "marketId");
  const type = value(record, "type");
  const photo = value(record, "photo");
  const date = dateValue(record);

  if (!promoterId || !clientId || !marketId)
    throw new Error("La marcación requiere Promotor, Mercado y Cliente.");
  if (!["ENTRADA", "SALIDA"].includes(type))
    throw new Error("El tipo de marcación debe ser ENTRADA o SALIDA.");
  if (!photo)
    throw new Error("La fotografía de la marcación es obligatoria.");

  const promoterResult = await db.query(
    "SELECT id,dni,role,status,data FROM users WHERE id=$1 LIMIT 1",
    [promoterId],
  );
  const promoter = promoterResult.rows[0];
  const promoterData = isRecord(promoter?.data) ? promoter.data : {};
  const role = String(promoter?.role || value(promoterData, "role") || "");
  if (
    !promoter ||
    promoter.status !== "ACTIVO" ||
    !["PROMOTOR", "PROMOTOR ROTATIVO", "PROMOTOR PERMANENTE"].includes(role)
  )
    throw new Error("El promotor de la marcación no existe.");

  const client = await db.query(
    "SELECT id FROM clients WHERE id=$1 AND market_id=$2 LIMIT 1",
    [clientId, marketId],
  );
  if (!client.rows.length)
    throw new Error("El Cliente no pertenece al Mercado.");

  const market = await db.query(
    "SELECT id FROM markets WHERE id=$1 LIMIT 1",
    [marketId],
  );
  if (!market.rows.length)
    throw new Error("El Mercado de la marcación no existe o está inactivo.");

  const assignment = await db.query(
    "SELECT market_ids,client_ids FROM assignments WHERE promoter_id=$1 LIMIT 1",
    [promoterId],
  );
  const coverage = assignment.rows[0];
  const allowedMarkets = coverage
    ? Array.isArray(coverage.market_ids)
      ? coverage.market_ids.map(String)
      : []
    : value(promoterData, "marketId")
      ? [value(promoterData, "marketId")]
      : [];
  const allowedClients = coverage && Array.isArray(coverage.client_ids)
    ? coverage.client_ids.map(String)
    : [];

  if (!allowedMarkets.includes(marketId))
    throw new Error("El Mercado no está asignado al promotor.");
  if (coverage && !allowedClients.includes(clientId))
    throw new Error("El Cliente no está asignado al promotor.");

  const campaignDay = campaignDateParts(date).day;
  const bounds = campaignDayBounds(campaignDay);

  // Serializa las marcaciones del mismo promotor/mercado/día para evitar
  // dos ENTRADA o dos SALIDA simultáneas con IDs distintos.
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    [`attendance:${promoterId}:${marketId}:${campaignDay}`],
  );

  const count = await db.query(
    `SELECT COUNT(*)::int AS count
       FROM attendance
      WHERE promoter_id=$1
        AND event_type=$2
        AND event_date >= $3::timestamptz
        AND event_date <= $4::timestamptz
        AND id<>$5`,
    [promoterId, type, bounds.start, bounds.end, value(record, "id")],
  );
  if (Number(count.rows[0]?.count || 0) >= 3)
    throw new Error(
      `Ya existe el máximo de 3 ${type === "ENTRADA" ? "entradas" : "salidas"} para ese día.`,
    );

  const latest = await db.query(
    `SELECT event_type
       FROM attendance
      WHERE promoter_id=$1
        AND market_id=$2
        AND event_date >= $3::timestamptz
        AND event_date < $4::timestamptz
        AND id<>$5
      ORDER BY event_date DESC,created_at DESC
      LIMIT 1`,
    [promoterId, marketId, bounds.start, date.toISOString(), value(record, "id")],
  );
  const latestType = String(latest.rows[0]?.event_type || "");
  if (type === "SALIDA" && latestType !== "ENTRADA")
    throw new Error("La Salida requiere una Entrada activa previa.");
  if (type === "ENTRADA" && latestType === "ENTRADA")
    throw new Error("Ya existe una Entrada activa previa.");

  return { role, campaignDay };
}

// Tope de sincronizaciones simultáneas. Las que exceden esperan aquí, en memoria,
// SIN tomar una conexión de la base: así siempre quedan conexiones libres para el
// panel (crear mercados, clientes, usuarios) y para las lecturas. Antes, una fila
// de sincronizaciones podía ocupar todo el pool y dejar colgado cualquier guardado.
const SYNC_CONCURRENCY = Math.max(1, Math.floor(Number(process.env.SYNC_CONCURRENCY) || 4));
let activeSyncs = 0;
const syncWaiters: Array<() => void> = [];
async function withSyncSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeSyncs < SYNC_CONCURRENCY) activeSyncs += 1;
  else await new Promise<void>((resolve) => syncWaiters.push(resolve)); // recibe el cupo liberado
  try {
    return await task();
  } finally {
    const next = syncWaiters.shift();
    if (next) next(); // el cupo pasa directo al siguiente en espera
    else activeSyncs -= 1;
  }
}

async function syncSnapshot(
  incoming: Partial<StorageSnapshot>,
  incomingRevision?: string | null,
  compactAttendance = false,
  compactSale = false,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Evita que sincronizaciones concurrentes retengan conexiones indefinidamente.
    // PostgreSQL revierte la transacción completa si se agota cualquiera de los límites.
    await client.query("SET LOCAL lock_timeout = '8s'");
    await client.query("SET LOCAL statement_timeout = '45s'");
    await client.query(
      "SELECT pg_advisory_xact_lock_shared(hashtextextended('catalog_revision',0))",
    );
    const catalogRevision = await readCatalogRevision(
      client as unknown as QueryClient,
    );
    const catalogIsAuthorized =
      !catalogRevision || incomingRevision === catalogRevision;
    const guardedIncoming: Partial<StorageSnapshot> =
      catalogRevision && !catalogIsAuthorized
        ? {
            ...incoming,
            markets: [],
            clients: [],
            inventory: [],
            assignments: [],
            movements: [],
            sales: [],
            attendance: [],
            closures: [],
            users: Array.isArray(incoming.users)
              ? incoming.users.filter(
                  (user) => value(user, "role") === "ANALISTA",
                )
              : incoming.users,
          }
        : { ...incoming, assignments: [] };
    const saleIdsToLock = new Set<string>();
    for (const sale of Array.isArray(guardedIncoming.sales)
      ? guardedIncoming.sales
      : []) {
      const saleId = value(sale, "id");
      if (saleId) saleIdsToLock.add(saleId);
    }
    for (const movement of Array.isArray(guardedIncoming.movements)
      ? guardedIncoming.movements
      : []) {
      const saleId = saleIdFromCanjeMovement(movement);
      if (saleId) saleIdsToLock.add(saleId);
    }
    for (const saleId of [...saleIdsToLock].sort()) {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`sale:${saleId}`],
      );
    }
    // El candado global del inventario solo se necesita cuando el lote puede tocar
    // stock o registros que las rutas administrativas modifican bajo ese candado.
    // Un lote de solo marcaciones ya queda serializado por su propio candado
    // (promotor+mercado+día en validateNewAttendance) y no mueve stock de almacén;
    // así deja de esperar detrás de ventas y canjes de otros promotores.
    const attendanceOnly = (Object.keys(guardedIncoming) as CollectionName[]).every(
      (name) =>
        name === "attendance" ||
        !Array.isArray(guardedIncoming[name]) ||
        guardedIncoming[name]!.length === 0,
    );
    if (!attendanceOnly) {
      await lockInventoryLedger(client as unknown as QueryClient);
    }
    // Solo se consultan los tombstones de los IDs que vienen en este lote
    // (antes se leía la tabla completa dos veces en cada sincronización).
    // El resultado es el mismo: un registro eliminado nunca se vuelve a crear.
    const tombstoneKeys = new Map<string, [string, string]>();
    const addTombstoneKey = (collection: string, recordId: string) => {
      if (recordId) tombstoneKeys.set(`${collection}:${recordId}`, [collection, recordId]);
    };
    for (const name of Object.keys(collectionConfig) as CollectionName[]) {
      const list = guardedIncoming[name];
      if (!Array.isArray(list)) continue;
      for (const record of list) {
        if (!isRecord(record)) continue;
        addTombstoneKey(name, value(record, "id"));
        if (name === "movements") {
          const saleId = saleIdFromCanjeMovement(record);
          if (saleId) addTombstoneKey("sales", saleId);
        }
      }
    }
    const tombstonePairs = [...tombstoneKeys.values()];
    const tombstones = tombstonePairs.length
      ? await client.query(
          `SELECT t.collection,t.record_id
             FROM app_storage_tombstones t
             JOIN unnest($1::text[],$2::text[]) AS k(collection,record_id)
               ON t.collection=k.collection AND t.record_id=k.record_id`,
          [tombstonePairs.map(([c]) => c), tombstonePairs.map(([, id]) => id)],
        )
      : { rows: [] as Array<Record<string, unknown>> };
    const deletedRecords = new Set(
      tombstones.rows.map((row) => `${row.collection}:${row.record_id}`),
    );
    const deletedSaleIds = new Set(
      tombstones.rows
        .filter((row) => row.collection === "sales")
        .map((row) => String(row.record_id)),
    );
    for (const name of Object.keys(collectionConfig) as CollectionName[]) {
      // inventory es histórico: nunca se acepta como fuente de saldo operativo.
      if (name === "inventory") continue;
      const sourceRecords = Array.isArray(guardedIncoming[name])
        ? guardedIncoming[name]
        : [];
      const records =
        name === "attendance"
          ? [...sourceRecords].sort(
              (first, second) =>
                dateValue(first).getTime() - dateValue(second).getTime(),
            )
          : sourceRecords;
      for (const record of records) {
        if (!isRecord(record)) continue;
        if (deletedRecords.has(`${name}:${value(record, "id")}`)) continue;
        const config = collectionConfig[name];
        // Solo se necesita saber si existe y su updatedAt; no traer el JSON completo.
        const existing = await client.query(
          `SELECT data->>'updatedAt' AS edited_at FROM ${config.table} WHERE ${config.column}=$1`,
          [value(record, config.key)],
        );
        const editedAt = existing.rows[0]?.edited_at;
        if (
          editedAt &&
          (!recordDate(record) || String(editedAt) > String(recordDate(record)))
        )
          continue;
        if (
          name === "sales" &&
          record &&
          typeof record === "object" &&
          deletedSaleIds.has(value(record, "id"))
        )
          continue;
        if (name === "movements" && record && typeof record === "object") {
          if (isLegacyMarketInventoryMovement(record)) continue;
          const saleId = saleIdFromCanjeMovement(record);
          if (saleId && deletedSaleIds.has(saleId)) continue;
        }
        if (record && typeof record === "object") {
          const isNewRecord = !existing.rows.length;
          if (isNewRecord && name === "attendance") {
            await validateNewAttendance(
              client as unknown as QueryClient,
              record,
            );
          }
          // Una salida nueva genera cierre y dos consumos editables en cero.
          // Se ejecuta en la misma transacción de la marcación y con IDs estables.
          if (isNewRecord && name === "attendance" && value(record, "type") === "SALIDA") {
            const attendanceId = value(record, "id");
            const promoterId = value(record, "promoterId");
            const marketId = value(record, "marketId");
            const clientId = value(record, "clientId");
            const date = dateValue(record);
            const closureId = `CLOSE-${attendanceId}`;
            await upsertRecord(client as unknown as QueryClient, "closures", {
              id: closureId, promoterId, marketId, clientId,
              tastingUsed: 0, tasting900g: 0, tasting85g: 0, leads: 0,
              closureType: "MANUAL", date, status: "SINCRONIZADA",
            });
            // Lo declarado en la Entrada del día se suma a este cierre.
            const declaredAtEntry = await linkEntryTastingToClosure(
              client as unknown as QueryClient, closureId, promoterId, marketId, date.toISOString(),
            );
            for (const [suffix, productId, label] of [
              ["900G", "PANETON_900G", "Panetón 900 g"],
              ["85G", "PANETON_85G", "Panetón 85 g"],
            ]) {
              if (declaredAtEntry.has(productId)) continue;
              await upsertRecord(client as unknown as QueryClient, "movements", {
                id: `DEG-${attendanceId}-${suffix}`, marketId,
                kind: "DEGUSTACION", quantity: 0,
                actorId: promoterId, promoterId, closureId,
                degustacionProductId: productId,
                degustacionProductLabel: label,
                date, status: "SINCRONIZADA",
              });
            }
            if (declaredAtEntry.size)
              await recalculateDegustacionClosure(client as unknown as QueryClient, promoterId, marketId, date.toISOString());
          }
          if (isNewRecord && name === "sales") {
            // La zona se decide con el mercado guardado en la base (no con lo que
            // envía el celular, que puede venir de una versión anterior de la app).
            const saleMarket = await client.query(
              "SELECT data FROM markets WHERE id=$1 LIMIT 1",
              [value(record, "marketId")],
            );
            const saleMarketData = isRecord(saleMarket.rows[0]?.data) ? saleMarket.rows[0].data : null;
            const zone = await saleNoCanjeZone(client as unknown as QueryClient, record, saleMarketData);
            if (zone) {
              enforceSaleWithoutCanje(record, zone);
              record.canjeProgram = "TRADICIONAL";
            }
            else {
              // Zona, vigencia y mínimo de planchas según el módulo Dinámicas. Si solo falla el mínimo
              // (ej. Tacna < 4 planchas con una versión Nueva), la venta queda sin canje, como antes.
              const minimumBlocked = await assertCanjeProgramAllowed(client as unknown as QueryClient, record, saleMarketData, { checkDate: false });
              const exclusion =
                canjeProgramOf(record) === NO_CANJE_PROGRAM_ID
                  ? ("VENTA_SIN_CANJES" as const)
                  : (minimumBlocked ? ("TACNA_MENOS_4" as const) : null) ||
                    (await productCanjeExclusion(client as unknown as QueryClient, record));
              if (exclusion) enforceSaleWithoutCanje(record, exclusion);
              if (exclusion === "TACNA_MENOS_4")
                record.canjeProgram = programById(canjeProgramOf(record))?.fallbackId || DEFAULT_PROGRAM_ID;
            }
            const validatedRule = await validateSubmittedRedemptionRule(
              client as unknown as QueryClient,
              record,
              dateValue(record),
            );
            if (validatedRule) {
              record.redemptionRuleId = validatedRule.id;
              record.redemptionRuleCode = validatedRule.code;
              record.redemptionRuleName = validatedRule.name;
              record.redemptionRuleSnapshot = {
                code: validatedRule.code,
                name: validatedRule.name,
                items: validatedRule.items,
                accessory: validatedRule.accessory,
                appliedFactor: validatedRule.appliedFactor,
              };
            }
            requireFinalClientForCanje(record);
          }
          if (isNewRecord && name === "sales" && hasRedemptionConsumption(record)) {
            const requirementsSource = isRecord(record.redemptionItems) ? record.redemptionItems : {};
            const requirements = Object.fromEntries(
              redemptionItemIds.map((itemId) => [itemId, Math.max(0, Math.floor(Number(requirementsSource[itemId]) || 0))]),
            );
            await applyWarehouseStockMovement(
              client as unknown as QueryClient,
              value(record, "marketId"),
              requirements,
              "CANJE",
              value(record, "promoterId") || value(record, "createdById") || "SYNC",
              `SALE:${value(record, "id")}`,
            );
          }
          if (name === "movements" && value(record, "kind") === "DEGUSTACION") {
            const movementId = value(record, "id");
            const existingMovement = await client.query(
              "SELECT id FROM inventory_movements WHERE id=$1 LIMIT 1",
              [movementId],
            );
            if (!existingMovement.rows.length) {
              const productId = value(record, "degustacionProductId");
              const quantity = Math.max(0, Math.trunc(Number(record.quantity) || 0));
              const maxQuantity =
                productId === "PANETON_900G"
                  ? 2
                  : productId === "PANETON_85G"
                    ? 8
                    : 0;
              if (!maxQuantity)
                throw new Error("La presentación de degustación no es válida.");
              if (quantity < 1 || quantity > maxQuantity)
                throw new Error(
                  `Cantidad inválida para ${productId}. Máximo permitido: ${maxQuantity}.`,
                );
              await applyWarehouseStockMovement(
                client as unknown as QueryClient,
                value(record, "marketId"),
                { [productId]: quantity },
                "DEGUSTACION",
                value(record, "actorId") || value(record, "promoterId"),
                `DEGUSTACION:${movementId}`,
              );
            }
          }
          await upsertRecord(client as unknown as QueryClient, name, record);
        }
      }
    }
    await client.query("COMMIT");
    // Invalida la caché aunque el celular haya cortado la conexión antes.
    bumpDataVersion();
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (compactSale) {
    const ids = (Array.isArray(incoming.sales) ? incoming.sales : [])
      .map((record) => value(record, "id")).filter(Boolean);
    const result = await pool.query(
      "SELECT data,status FROM sales WHERE id = ANY($1::text[])", [ids],
    );
    return {
      sales: result.rows.map((row) => ({
        ...(row.data as StoredRecord),
        status: String(row.status || "SINCRONIZADA"),
      })),
    };
  }
  if (compactAttendance) {
    // Confirmar únicamente la marcación y sus registros relacionados.
    // La transacción ya fue confirmada; no cargar todas las tablas.
    const ids = (Array.isArray(incoming.attendance) ? incoming.attendance : [])
      .map((record) => value(record, "id")).filter(Boolean);
    const attendance = await pool.query(
      "SELECT data,status FROM attendance WHERE id = ANY($1::text[])", [ids],
    );
    const movementIds = ids.flatMap((id) => [`DEG-${id}-900G`, `DEG-${id}-85G`]);
    const closureIds = ids.map((id) => `CLOSE-${id}`);
    const [movements, closures] = await Promise.all([
      pool.query("SELECT data,status FROM inventory_movements WHERE id = ANY($1::text[])", [movementIds]),
      pool.query("SELECT data,status FROM session_closures WHERE id = ANY($1::text[])", [closureIds]),
    ]);
    const confirmed = (rows: Array<{ data: StoredRecord; status: string }>) =>
      rows.map((row) => ({ ...row.data, status: row.status || "SINCRONIZADA" }));
    return {
      attendance: confirmed(attendance.rows),
      movements: confirmed(movements.rows),
      closures: confirmed(closures.rows),
    };
  }
  return readSnapshot();
}

// Admin o analista con pase válido. Se mantiene la verificación por DNI y clave
// (encabezados x-admin-*) para versiones anteriores de la app.
function sessionAdminActor(req: Request) {
  const session = sessionOf(req);
  if (!session || !["ADMIN", "ANALISTA"].includes(session.role)) return null;
  return { id: session.id, role: session.role, data: session.data };
}

async function authorizedTradeActor(req: Request) {
  const fromSession = sessionAdminActor(req);
  if (fromSession) return fromSession;
  const dni = req.get("x-admin-dni") || "";
  const key = req.get("x-admin-key") || "";
  if (!dni || !key) return null;
  const credentials = await pool.query(
    "SELECT id,role,data,password_hash,status FROM users WHERE dni=$1 LIMIT 1",
    [dni],
  );
  const actor = credentials.rows[0];
  const actorData = isRecord(actor?.data) ? actor.data : {};
  const actorRole = String(actor?.role || value(actorData, "role") || "");
  if (
    !actor ||
    actor.status !== "ACTIVO" ||
    !["ADMIN", "ANALISTA"].includes(actorRole) ||
    !actor.password_hash ||
    !(await verifyPassword(key, actor.password_hash))
  ) return null;
  return { id: String(actor.id), role: actorRole, data: actorData };
}

async function validateSubmittedRedemptionRule(
  client: QueryClient,
  sale: StoredRecord,
  saleDate: Date,
) {
  const ruleId = value(sale, "redemptionRuleId");
  if (!ruleId) return null;
  const result = await client.query(
    `SELECT id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,
            min_exclusive,repeatable,step_quantity,eligible_skus,accessory,
            items,valid_from,valid_to,priority,status,data
     FROM redemption_rules
     WHERE id=$1 AND status='ACTIVO'
     LIMIT 1`,
    [ruleId],
  );
  const rule = result.rows[0];
  if (!rule) throw new SyncRejectedError("La Escala de Canje seleccionada ya no está activa.");
  const ruleProgram = normalizeCanjeProgram(isRecord(rule.data) ? value(rule.data, "program") : "");
  const saleProgram = canjeProgramOf(sale);
  if (ruleProgram !== saleProgram)
    throw new SyncRejectedError(
      `Esta Escala es ${programLabel(ruleProgram)}: la venta está marcada como canje ${programLabel(saleProgram)}.`,
    );

  if (String(rule.sale_mode) !== value(sale, "mode"))
    throw new SyncRejectedError("La Escala de Canje no corresponde al tipo de venta.");

  const validFrom = rule.valid_from ? new Date(String(rule.valid_from)) : null;
  const validTo = rule.valid_to ? new Date(String(rule.valid_to)) : null;
  if (validFrom && saleDate < validFrom)
    throw new SyncRejectedError("La Escala de Canje aún no está vigente para esta fecha.");
  if (validTo && saleDate > validTo)
    throw new SyncRejectedError("La Escala de Canje ya no está vigente para esta fecha.");

  const accessory =
    value(sale, "mode") === "PLANCHAS"
      ? value(sale, "planchaAccessory") || "NINGUNO"
      : "NINGUNO";
  if (String(rule.accessory || "NINGUNO") !== accessory)
    throw new SyncRejectedError("La Escala de Canje no corresponde al accesorio seleccionado.");

  const quantity =
    String(rule.quantity_basis) === "UNITS"
      ? numeric(sale, "units")
      : numeric(sale, "planchas");
  const minQuantity = Number(rule.min_quantity || 0);
  const maxQuantity =
    rule.max_quantity === null || rule.max_quantity === undefined
      ? null
      : Number(rule.max_quantity);
  if (Boolean(rule.min_exclusive) ? quantity <= minQuantity : quantity < minQuantity)
    throw new SyncRejectedError("La compra no alcanza la cantidad mínima de esta escala.");
  if (maxQuantity !== null && quantity > maxQuantity)
    throw new SyncRejectedError("La compra supera la cantidad máxima de esta escala.");

  // Los minis se reconocen por nombre aunque el catálogo use otro código.
  const lineProducts = new Map(
    (Array.isArray(sale.planchaLines) ? sale.planchaLines.filter(isRecord) : []).map((line) => [
      value(line, "sku"),
      value(line, "product"),
    ]),
  );
  const draftSkus = saleItemDrafts(sale).map((item) => item.sku);
  const draftCatalog = await catalogProductsBySku(client, draftSkus);
  const saleSkus = draftSkus.map((sku) =>
    canonicalMiniSku(sku, lineProducts.get(sku) || draftCatalog.get(sku.toUpperCase())?.product || ""),
  );
  const eligibleSkus = Array.isArray(rule.eligible_skus)
    ? rule.eligible_skus.map((sku: unknown) => String(sku))
    : [];
  if (
    eligibleSkus.length &&
    (saleSkus.length === 0 || saleSkus.some((sku) => !eligibleSkus.includes(sku)))
  )
    throw new SyncRejectedError("Uno o más productos no pertenecen a la Escala de Canje seleccionada.");

  let factor = 1;
  if (Boolean(rule.repeatable)) {
    const step = Math.max(
      0,
      Number(rule.step_quantity || 0) || Number(rule.min_quantity || 0),
    );
    if (step <= 0) throw new SyncRejectedError("La escala repetible no tiene un paso válido.");
    factor = Math.max(1, Math.floor(quantity / step));
  }
  const miniOnlyRule =
    eligibleSkus.length > 0 && eligibleSkus.every((sku: string) => miniHalfPlanchaSkus.has(sku));
  if (
    value(sale, "mode") === "PLANCHAS" &&
    numeric(sale, "planchas") >= 80 &&
    !miniOnlyRule &&
    programById(saleProgram)?.multiplier !== false
  ) {
    // Multiplicador (x2-x4) desde 80 planchas: Tradicional, Excepcional y Solo Avena.
    factor *= Math.max(1, Math.min(4, Math.floor(numeric(sale, "planchaMultiplier") || 1)));
  }

  const ruleItems = isRecord(rule.items) ? rule.items : {};
  const requestedItems = isRecord(sale.redemptionItems) ? sale.redemptionItems : {};
  for (const itemId of redemptionItemIds) {
    const expected =
      Math.max(0, Math.floor(Number(ruleItems[itemId]) || 0)) * factor;
    const requested = Math.max(
      0,
      Math.floor(Number(requestedItems[itemId]) || 0),
    );
    // Mandil / Batea solo son opcionales cuando son el accesorio elegido de la escala (Tradicional antigua
    // "+ Mandil" / "+ Batea" desde 10 planchas). En las versiones Nuevas la Batea es parte del canje: obligatoria.
    const optionalAccessory = (itemId === "MANDIL" || itemId === "BATEA") && value(rule, "accessory") === itemId;
    const validQuantity = optionalAccessory
      ? requested >= 0 && requested <= expected
      : requested === expected;
    if (!validQuantity)
      throw new SyncRejectedError(
        optionalAccessory
          ? `El canje no coincide con ${String(rule.name || rule.code)}: ${itemId} no puede superar ${expected}.`
          : `El canje no coincide con ${String(rule.name || rule.code)}: ${itemId} debe ser ${expected}.`,
      );
  }

  const expectedHasCanje = redemptionItemIds.some(
    (itemId) => Math.max(0, Number(ruleItems[itemId]) || 0) * factor > 0,
  );
  if (expectedHasCanje !== Boolean(value(sale, "bonus")))
    throw new SyncRejectedError("La venta no conserva la bonificación definida por la escala.");

  return {
    id: String(rule.id),
    code: String(rule.code),
    name: String(rule.name),
    items: Object.fromEntries(
      redemptionItemIds.map((itemId) => [
        itemId,
        Math.max(0, Math.floor(Number(ruleItems[itemId]) || 0)) * factor,
      ]),
    ),
    accessory: String(rule.accessory || "NINGUNO"),
    appliedFactor: factor,
  };
}

async function authorizedWarehouseActor(req: Request) {
  return authorizedTradeActor(req);
}

const warehouseTransferItemIds = [
  "PANETON_900G",
  "PANETON_85G",
  "AVENA",
  "BATEA",
  "MANDIL",
  "SPAGHETTI",
] as const;

function normalizeTransferItems(input: unknown) {
  const record = isRecord(input) ? input : {};
  const items: Record<string, number> = {};
  for (const itemId of warehouseTransferItemIds) {
    const quantity = Math.max(0, Math.floor(Number(record[itemId]) || 0));
    if (quantity > 0) items[itemId] = quantity;
  }
  return items;
}

async function lockTransferWarehouses(
  db: QueryClient,
  sourceWarehouseId: string,
  destinationWarehouseId: string,
) {
  if (!sourceWarehouseId || !destinationWarehouseId)
    throw new Error("Selecciona almacén origen y destino.");
  if (sourceWarehouseId === destinationWarehouseId)
    throw new Error("El almacén origen y destino deben ser diferentes.");
  const ids = [sourceWarehouseId, destinationWarehouseId].sort();
  const result = await db.query(
    "SELECT id,name,status,stock,data FROM warehouses WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE",
    [ids],
  );
  if (result.rows.length !== 2)
    throw new Error("Uno de los almacenes no existe.");
  const byId = new Map(result.rows.map((row) => [String(row.id), row]));
  const source = byId.get(sourceWarehouseId);
  const destination = byId.get(destinationWarehouseId);
  if (!source || !destination)
    throw new Error("No se pudieron identificar los almacenes del traslado.");
  if (source.status !== "ACTIVO" || destination.status !== "ACTIVO")
    throw new Error("Origen y destino deben estar activos.");
  return { source, destination };
}

async function applyWarehouseTransfer(
  db: QueryClient,
  transferId: string,
  sourceWarehouseId: string,
  destinationWarehouseId: string,
  items: Record<string, number>,
  actorId: string,
  movementDate: string,
) {
  const { source, destination } = await lockTransferWarehouses(
    db,
    sourceWarehouseId,
    destinationWarehouseId,
  );
  const sourceStock = isRecord(source.stock) ? { ...source.stock } : {};
  const destinationStock = isRecord(destination.stock) ? { ...destination.stock } : {};
  const entries = Object.entries(items).filter(([, quantity]) => quantity > 0);
  if (!entries.length) throw new Error("Ingresa al menos un producto para trasladar.");

  for (const [itemId, quantity] of entries) {
    const available = Math.max(0, Number(sourceStock[itemId]) || 0);
    if (available < quantity)
      throw new Error(
        `Stock insuficiente de ${itemId} en ${source.name}. Disponible: ${available}.`,
      );
  }

  for (const [itemId, quantity] of entries) {
    sourceStock[itemId] = Math.max(0, Number(sourceStock[itemId]) || 0) - quantity;
    destinationStock[itemId] =
      Math.max(0, Number(destinationStock[itemId]) || 0) + quantity;

    const outMovement = {
      id: `TRS-OUT-${transferId}-${itemId}-${randomUUID()}`,
      warehouseId: sourceWarehouseId,
      kind: "TRASLADO_SALIDA",
      itemId,
      quantity: -quantity,
      actorId,
      transferId,
      referenceId: `TRANSFER:${transferId}`,
      date: movementDate,
      destinationWarehouseId,
    };
    const inMovement = {
      id: `TRS-IN-${transferId}-${itemId}-${randomUUID()}`,
      warehouseId: destinationWarehouseId,
      kind: "TRASLADO_ENTRADA",
      itemId,
      quantity,
      actorId,
      transferId,
      referenceId: `TRANSFER:${transferId}`,
      date: movementDate,
      sourceWarehouseId,
    };
    await db.query(
      "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [outMovement.id, sourceWarehouseId, outMovement.kind, itemId, -quantity, actorId, movementDate, outMovement],
    );
    await db.query(
      "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [inMovement.id, destinationWarehouseId, inMovement.kind, itemId, quantity, actorId, movementDate, inMovement],
    );
  }

  await db.query(
    "UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true),updated_at=now() WHERE id=$1",
    [sourceWarehouseId, sourceStock],
  );
  await db.query(
    "UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true),updated_at=now() WHERE id=$1",
    [destinationWarehouseId, destinationStock],
  );
}

async function reverseWarehouseTransfer(
  db: QueryClient,
  transfer: {
    id: string;
    source_warehouse_id: string;
    destination_warehouse_id: string;
    items: unknown;
  },
  actorId: string,
) {
  const items = normalizeTransferItems(transfer.items);
  const { source, destination } = await lockTransferWarehouses(
    db,
    String(transfer.source_warehouse_id),
    String(transfer.destination_warehouse_id),
  );
  const sourceStock = isRecord(source.stock) ? { ...source.stock } : {};
  const destinationStock = isRecord(destination.stock) ? { ...destination.stock } : {};
  const entries = Object.entries(items).filter(([, quantity]) => quantity > 0);

  for (const [itemId, quantity] of entries) {
    const destinationAvailable = Math.max(0, Number(destinationStock[itemId]) || 0);
    if (destinationAvailable < quantity) {
      throw new Error(
        `No se puede editar/eliminar el traslado porque ${destination.name} ya no tiene suficientes unidades de ${itemId} para revertirlo. Disponible: ${destinationAvailable}.`,
      );
    }
  }

  const movementDate = new Date().toISOString();
  for (const [itemId, quantity] of entries) {
    sourceStock[itemId] = Math.max(0, Number(sourceStock[itemId]) || 0) + quantity;
    destinationStock[itemId] =
      Math.max(0, Number(destinationStock[itemId]) || 0) - quantity;
    const sourceMovement = {
      id: `TRS-REV-SRC-${transfer.id}-${itemId}-${randomUUID()}`,
      warehouseId: String(transfer.source_warehouse_id),
      kind: "TRASLADO_REVERSION_ORIGEN",
      itemId,
      quantity,
      actorId,
      transferId: transfer.id,
      referenceId: `TRANSFER:${transfer.id}`,
      date: movementDate,
    };
    const destinationMovement = {
      id: `TRS-REV-DST-${transfer.id}-${itemId}-${randomUUID()}`,
      warehouseId: String(transfer.destination_warehouse_id),
      kind: "TRASLADO_REVERSION_DESTINO",
      itemId,
      quantity: -quantity,
      actorId,
      transferId: transfer.id,
      referenceId: `TRANSFER:${transfer.id}`,
      date: movementDate,
    };
    await db.query(
      "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [sourceMovement.id, transfer.source_warehouse_id, sourceMovement.kind, itemId, quantity, actorId, movementDate, sourceMovement],
    );
    await db.query(
      "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [destinationMovement.id, transfer.destination_warehouse_id, destinationMovement.kind, itemId, -quantity, actorId, movementDate, destinationMovement],
    );
  }

  await db.query(
    "UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true),updated_at=now() WHERE id=$1",
    [transfer.source_warehouse_id, sourceStock],
  );
  await db.query(
    "UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true),updated_at=now() WHERE id=$1",
    [transfer.destination_warehouse_id, destinationStock],
  );
}

async function warehouseForMarket(db: QueryClient, marketId: string) {
  const marketResult = await db.query("SELECT data FROM markets WHERE id=$1 LIMIT 1", [marketId]);
  const marketData = isRecord(marketResult.rows[0]?.data) ? marketResult.rows[0].data : {};
  const directWarehouseId = value(marketData, "warehouseId");
  if (directWarehouseId) {
    const direct = await db.query("SELECT id,name,stock,data FROM warehouses WHERE id=$1 LIMIT 1", [directWarehouseId]);
    if (!direct.rows.length) throw new SyncRejectedError("El almacén asignado al mercado no existe.");
    return direct.rows[0];
  }
  const legacy = await db.query("SELECT id,name,stock,data FROM warehouses WHERE $1 = ANY(market_ids) LIMIT 2", [marketId]);
  if (!legacy.rows.length) throw new SyncRejectedError("El mercado no tiene almacén asignado.");
  if (legacy.rows.length > 1) throw new SyncRejectedError("El mercado está asignado a más de un almacén.");
  return legacy.rows[0];
}

async function applyWarehouseStockMovement(
  db: QueryClient,
  marketId: string,
  requirements: Record<string, number>,
  kind: string,
  actorId: string,
  referenceId: string,
) {
  const warehouse = await warehouseForMarket(db, marketId);
  const locked = await db.query("SELECT id,name,stock FROM warehouses WHERE id=$1 FOR UPDATE", [warehouse.id]);
  const row = locked.rows[0];
  const stock = isRecord(row.stock) ? { ...row.stock } : {};
  for (const [itemId, raw] of Object.entries(requirements)) {
    const quantity = Math.max(0, Math.floor(Number(raw) || 0));
    if (!quantity) continue;
    const available = Math.max(0, Number(stock[itemId]) || 0);
    if (available < quantity) throw new SyncRejectedError(`Stock insuficiente de ${itemId} en ${row.name}. Disponible: ${available}.`);
  }
  const now = new Date().toISOString();
  for (const [itemId, raw] of Object.entries(requirements)) {
    const quantity = Math.max(0, Math.floor(Number(raw) || 0));
    if (!quantity) continue;
    stock[itemId] = Math.max(0, Number(stock[itemId]) || 0) - quantity;
    const movement = { id:`ALM-CONS-${randomUUID()}`, warehouseId:String(row.id), marketId, kind, itemId, quantity:-quantity, actorId, referenceId, date:now };
    await db.query("INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [movement.id,row.id,kind,itemId,-quantity,actorId,now,movement]);
  }
  await db.query("UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true),updated_at=now() WHERE id=$1", [row.id,stock]);
  return { warehouseId:String(row.id), stock };
}

async function restoreWarehouseStockMovements(db: QueryClient, referenceId: string, actorId: string) {
  const existing = await db.query(
    "SELECT id,warehouse_id,item_id,quantity,data FROM warehouse_movements WHERE data->>'referenceId'=$1 AND quantity<0 FOR UPDATE",
    [referenceId],
  );
  if (!existing.rows.length) return 0;
  const grouped = new Map<string, Array<{itemId:string; quantity:number; sourceId:string}>>();
  for (const row of existing.rows) {
    const items = grouped.get(String(row.warehouse_id)) || [];
    items.push({ itemId:String(row.item_id), quantity:Math.abs(Number(row.quantity)||0), sourceId:String(row.id) });
    grouped.set(String(row.warehouse_id),items);
  }
  const now = new Date().toISOString();
  let restored = 0;
  for (const [warehouseId,items] of grouped) {
    const locked = await db.query("SELECT stock FROM warehouses WHERE id=$1 FOR UPDATE",[warehouseId]);
    if (!locked.rows.length) continue;
    const stock = isRecord(locked.rows[0].stock) ? { ...locked.rows[0].stock } : {};
    for (const item of items) {
      const already = await db.query("SELECT 1 FROM warehouse_movements WHERE data->>'restoresMovementId'=$1 LIMIT 1",[item.sourceId]);
      if (already.rows.length) continue;
      stock[item.itemId]=Math.max(0,Number(stock[item.itemId])||0)+item.quantity;
      const movement={id:`ALM-REST-${randomUUID()}`,warehouseId,itemId:item.itemId,quantity:item.quantity,kind:"RESTAURACION",actorId,referenceId,date:now,restoresMovementId:item.sourceId};
      await db.query("INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[movement.id,warehouseId,movement.kind,item.itemId,item.quantity,actorId,now,movement]);
      restored += 1;
    }
    await db.query("UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true),updated_at=now() WHERE id=$1",[warehouseId,stock]);
  }
  return restored;
}

// Degustación declarada en la primera Entrada del día: al cerrar la jornada (Salida manual
// o cierre automático) se vincula al cierre para que sume en tasting_used / leads.
// Devuelve las presentaciones ya declaradas, para no crear consumos en cero duplicados.
async function linkEntryTastingToClosure(
  db: QueryClient,
  closureId: string,
  promoterId: string,
  marketId: string,
  closureDate: string,
): Promise<Set<string>> {
  const linked = new Set<string>();
  if (!closureId || !promoterId || !marketId || !closureDate) return linked;
  const limaDay = new Date(closureDate).toLocaleDateString("en-CA", { timeZone: "America/Lima" });
  const rows = await db.query(
    `SELECT id,data FROM inventory_movements
      WHERE kind='DEGUSTACION'
        AND market_id=$1
        AND COALESCE(data->>'promoterId',data->>'actorId','')=$2
        AND data->>'origin'='ENTRADA'
        AND COALESCE(data->>'closureId','')=''
        AND movement_date >= $3::timestamptz
        AND movement_date <= $4::timestamptz + interval '1 minute'`,
    [marketId, promoterId, `${limaDay}T00:00:00-05:00`, closureDate],
  );
  for (const row of rows.rows) {
    const data = isRecord(row.data) ? row.data : {};
    linked.add(value(data, "degustacionProductId"));
    await db.query(
      "UPDATE inventory_movements SET data = COALESCE(data,'{}'::jsonb) || jsonb_build_object('closureId',$2::text), updated_at=now() WHERE id=$1",
      [row.id, closureId],
    );
  }
  return linked;
}

async function recalculateDegustacionClosure(
  db: QueryClient,
  promoterId: string,
  marketId: string,
  movementDate: string,
) {
  if (!promoterId || !marketId || !movementDate) return;

  const closures = await db.query(
    `SELECT id,data,closure_date
       FROM session_closures
      WHERE promoter_id=$1
        AND market_id=$2
        AND ABS(EXTRACT(EPOCH FROM (closure_date - $3::timestamptz))) <= 43200
      ORDER BY ABS(EXTRACT(EPOCH FROM (closure_date - $3::timestamptz)))
      LIMIT 1
      FOR UPDATE`,
    [promoterId, marketId, movementDate],
  );
  const closure = closures.rows[0];
  if (!closure) return;

  const closureDate = new Date(String(closure.closure_date)).toISOString();
  const movements = await db.query(
    `SELECT quantity,data
       FROM inventory_movements
      WHERE kind='DEGUSTACION'
        AND market_id=$1
        AND COALESCE(data->>'promoterId',data->>'actorId','')=$2
        AND (
          movement_date BETWEEN $3::timestamptz - interval '1 minute'
                            AND $3::timestamptz + interval '1 minute'
          OR data->>'closureId' = $4
        )`,
    [marketId, promoterId, closureDate, String(closure.id)],
  );

  let tasting900g = 0;
  let tasting85g = 0;
  for (const row of movements.rows) {
    const data = isRecord(row.data) ? row.data : {};
    const productId = value(data, "degustacionProductId");
    const quantity = Math.max(0, Math.floor(Number(row.quantity) || 0));
    if (productId === "PANETON_85G") tasting85g += quantity;
    else if (productId === "PANETON_900G" || productId === "PANETON")
      tasting900g += quantity;
  }
  const tastingUsed = tasting900g + tasting85g;
  const leads = tasting900g * 80 + tasting85g * 10;
  const updatedAt = new Date().toISOString();
  const data = isRecord(closure.data) ? closure.data : {};
  const nextData = {
    ...data,
    tastingUsed,
    tasting900g,
    tasting85g,
    leads,
    updatedAt,
  };
  await db.query(
    `UPDATE session_closures
        SET tasting_used=$2,
            leads=$3,
            data=$4,
            record_updated_at=$5,
            updated_at=now()
      WHERE id=$1`,
    [closure.id, tastingUsed, leads, nextData, updatedAt],
  );
}


router.get("/app-storage/warehouses/:id/audit", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede auditar almacenes." });
  const warehouseId=String(req.params.id||"");
  const warehouseResult=await pool.query("SELECT id,name,stock,data FROM warehouses WHERE id=$1 LIMIT 1",[warehouseId]);
  if(!warehouseResult.rows.length) return void res.status(404).json({message:"El almacén no existe."});
  const movements=await pool.query(
    `SELECT wm.id,wm.kind,wm.item_id,wm.quantity,wm.actor_id,wm.movement_date,wm.data,
            COALESCE(m.name,wm.data->>'marketId','') AS market_name,
            COALESCE(u.data->>'name',u.dni,wm.actor_id,'') AS actor_name
       FROM warehouse_movements wm
       LEFT JOIN markets m ON m.id=wm.data->>'marketId'
       LEFT JOIN users u ON u.id=wm.actor_id
      WHERE wm.warehouse_id=$1
      ORDER BY wm.movement_date,wm.id`,
    [warehouseId],
  );
  const totals:Record<string,{entries:number;exits:number;net:number}>={};
  for(const row of movements.rows){
    const item=String(row.item_id||"SIN_ITEM");
    const q=Number(row.quantity)||0;
    const current=totals[item]||{entries:0,exits:0,net:0};
    if(q>0)current.entries+=q; else current.exits+=Math.abs(q);
    current.net+=q; totals[item]=current;
  }
  res.json({warehouse:{id:warehouseResult.rows[0].id,name:warehouseResult.rows[0].name,stock:warehouseResult.rows[0].stock},totals,movements:movements.rows});
});

router.post("/app-storage/warehouses/regularize-history", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede regularizar almacenes." });
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const warehouses=await db.query("SELECT id,name,stock FROM warehouses ORDER BY name FOR UPDATE");
    const markets=await db.query("SELECT id,data FROM markets");
    const warehouseByMarket=new Map<string,string>();
    for(const row of markets.rows){
      const data=isRecord(row.data)?row.data:{};
      const warehouseId=value(data,"warehouseId");
      if(warehouseId) warehouseByMarket.set(String(row.id),warehouseId);
    }
    const baseByWarehouse=new Map<string,Record<string,number>>();
    const baseDateByWarehouse=new Map<string,string|null>();
    for(const warehouse of warehouses.rows){
      const warehouseId=String(warehouse.id);
      const correction=await db.query("SELECT data,movement_date FROM warehouse_movements WHERE warehouse_id=$1 AND kind='CORRECCION_IMPORTACION' ORDER BY movement_date DESC,created_at DESC LIMIT 1",[warehouseId]);
      const stock:Record<string,number>=Object.fromEntries(warehouseStockItemIds.map(itemId=>[itemId,0]));
      let baseDate:string|null=null;
      if(correction.rows.length){
        const data=isRecord(correction.rows[0].data)?correction.rows[0].data:{};
        const quantities=isRecord(data.quantities)?data.quantities:{};
        for(const itemId of Object.keys(stock)) stock[itemId]=Math.max(0,Math.floor(Number(quantities[itemId])||0));
        baseDate=correction.rows[0].movement_date?new Date(correction.rows[0].movement_date).toISOString():null;
      } else {
        const initial=await db.query("SELECT item_id,SUM(quantity)::numeric AS quantity,MAX(movement_date) AS base_date FROM warehouse_movements WHERE warehouse_id=$1 AND kind='CARGA_INICIAL' GROUP BY item_id",[warehouseId]);
        if(!initial.rows.length) continue;
        for(const row of initial.rows) if(Object.prototype.hasOwnProperty.call(stock,String(row.item_id))) stock[String(row.item_id)]=Math.max(0,Number(row.quantity)||0);
        const dates=initial.rows.map((row:any)=>row.base_date).filter(Boolean).map((v:any)=>new Date(v).getTime());
        baseDate=dates.length?new Date(Math.max(...dates)).toISOString():null;
      }
      if(baseDate){
        const recargas=await db.query("SELECT item_id,SUM(quantity)::numeric AS quantity FROM warehouse_movements WHERE warehouse_id=$1 AND kind='RECARGA' AND movement_date>$2 GROUP BY item_id",[warehouseId,baseDate]);
        for(const row of recargas.rows) if(Object.prototype.hasOwnProperty.call(stock,String(row.item_id))) stock[String(row.item_id)]+=Math.max(0,Number(row.quantity)||0);
        const manualSubtractions=await db.query("SELECT item_id,SUM(quantity)::numeric AS quantity FROM warehouse_movements WHERE warehouse_id=$1 AND kind='AJUSTE_RESTA' AND movement_date>$2 GROUP BY item_id",[warehouseId,baseDate]);
        for(const row of manualSubtractions.rows){
          const itemId=String(row.item_id);
          if(!Object.prototype.hasOwnProperty.call(stock,itemId)) continue;
          const quantity=Number(row.quantity)||0;
          stock[itemId]=Math.max(0,(Number(stock[itemId])||0)+quantity);
        }
        const tastingAdjustments=await db.query("SELECT item_id,SUM(quantity)::numeric AS quantity FROM warehouse_movements WHERE warehouse_id=$1 AND kind='AJUSTE_DEGUSTACION' AND movement_date>$2 GROUP BY item_id",[warehouseId,baseDate]);
        for(const row of tastingAdjustments.rows){
          const itemId=String(row.item_id);
          if(!Object.prototype.hasOwnProperty.call(stock,itemId)) continue;
          stock[itemId]=Math.max(0,(Number(stock[itemId])||0)+(Number(row.quantity)||0));
        }
        const initialAdjustments=await db.query("SELECT item_id,SUM(quantity)::numeric AS quantity FROM warehouse_movements WHERE warehouse_id=$1 AND kind='AJUSTE_STOCK_INICIAL' AND movement_date>$2 GROUP BY item_id",[warehouseId,baseDate]);
        for(const row of initialAdjustments.rows){
          const itemId=String(row.item_id);
          if(!Object.prototype.hasOwnProperty.call(stock,itemId)) continue;
          const quantity=Number(row.quantity)||0;
          stock[itemId]=Math.max(0,(Number(stock[itemId])||0)+quantity);
        }
      }
      baseByWarehouse.set(warehouseId,stock);
      baseDateByWarehouse.set(warehouseId,baseDate);
    }
    const normalizeWarehouseName=(input:unknown)=>String(input||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim().toUpperCase();
    const explicitAdjustments:Record<string,Record<string,number>>={
      TRUJILLO:{AVENA:120,SPAGHETTI:100},
      "LA PARADA":{PANETON_900G:21,PANETON_85G:21},
      "UNICACHI NORTE":{AVENA:1200},
      PRODUCTORES:{AVENA:1200},
    };
    let explicitAdjustmentsApplied=0;
    for(const warehouse of warehouses.rows){
      const warehouseId=String(warehouse.id);
      const stock=baseByWarehouse.get(warehouseId);
      if(!stock) continue;
      const adjustment=explicitAdjustments[normalizeWarehouseName(warehouse.name)];
      if(!adjustment) continue;
      for(const [itemId,quantity] of Object.entries(adjustment)){
        stock[itemId]=(Number(stock[itemId])||0)+Math.max(0,Math.floor(Number(quantity)||0));
      }
      explicitAdjustmentsApplied++;
    }
    const activeTransfers=await db.query(
      "SELECT id,source_warehouse_id,destination_warehouse_id,items,transfer_date FROM transfers WHERE status='ACTIVO' ORDER BY transfer_date,id",
    );
    let transfersProcessed=0;
    for(const transfer of activeTransfers.rows){
      const transferDate=new Date(transfer.transfer_date).toISOString();
      const sourceId=String(transfer.source_warehouse_id||"");
      const destinationId=String(transfer.destination_warehouse_id||"");
      const items=normalizeTransferItems(transfer.items);
      const sourceStock=baseByWarehouse.get(sourceId);
      const destinationStock=baseByWarehouse.get(destinationId);
      const sourceBaseDate=baseDateByWarehouse.get(sourceId);
      const destinationBaseDate=baseDateByWarehouse.get(destinationId);
      const applySource=Boolean(sourceStock)&&(!sourceBaseDate||new Date(transferDate).getTime()>new Date(sourceBaseDate).getTime());
      const applyDestination=Boolean(destinationStock)&&(!destinationBaseDate||new Date(transferDate).getTime()>new Date(destinationBaseDate).getTime());
      for(const [itemId,quantity] of Object.entries(items)){
        if(applySource&&sourceStock){
          if((Number(sourceStock[itemId])||0)<quantity)
            throw new Error(`Stock insuficiente de ${itemId} al reconstruir traslado ${transfer.id} desde almacén origen.`);
          sourceStock[itemId]=(Number(sourceStock[itemId])||0)-quantity;
        }
        if(applyDestination&&destinationStock)
          destinationStock[itemId]=(Number(destinationStock[itemId])||0)+quantity;
      }
      transfersProcessed++;
    }

    const canjes=await db.query("SELECT id,market_id,item_id,quantity,data FROM inventory_movements WHERE kind='CANJE' ORDER BY movement_date,id");
    const saleIdsWithCanje=new Set<string>();
    let canjesProcessed=0,tastingsProcessed=0,skipped=0;
    const subtract=(marketId:string,requirements:Record<string,number>,label:string)=>{
      const warehouseId=warehouseByMarket.get(marketId);
      if(!warehouseId){skipped++;return;}
      const stock=baseByWarehouse.get(warehouseId);
      if(!stock){skipped++;return;}
      for(const [itemId,raw] of Object.entries(requirements)){
        const qty=Math.max(0,Math.floor(Number(raw)||0));
        if(!qty)continue;
        if(!Object.prototype.hasOwnProperty.call(stock,itemId))continue;
        if(stock[itemId]<qty) throw new Error(`Stock insuficiente de ${itemId} al reconstruir ${label}. Disponible: ${stock[itemId]}, requerido: ${qty}.`);
        stock[itemId]-=qty;
      }
    };
    for(const row of canjes.rows){
      const movementId=String(row.id||"");
      const rawMatch=movementId.match(/^CAN-(.+)-([A-Z0-9_]+)$/);
      const match=rawMatch&&redemptionItemIds.includes(rawMatch[2])?rawMatch:null;
      if(match) saleIdsWithCanje.add(match[1]);
      const source=isRecord(row.data)?row.data:{};
      const components=isRecord(source.canjeComponents)?source.canjeComponents:null;
      const quantity=Math.max(0,Math.floor(Number(row.quantity)||0));
      const requirements:Record<string,number>={};
      if(components){
        for(const itemId of redemptionItemIds) requirements[itemId]=Math.max(0,Math.floor((Number(components[itemId])||0)*quantity));
      }else{
        const itemId=String(row.item_id||value(source,"itemId"));
        if(redemptionItemIds.includes(itemId)&&quantity) requirements[itemId]=quantity;
      }
      if(!Object.values(requirements).some(Number)){skipped++;continue;}
      subtract(String(row.market_id),requirements,`canje ${movementId}`);
      canjesProcessed++;
    }
    const sales=await db.query("SELECT id,market_id,data FROM sales WHERE data ? 'redemptionItems' ORDER BY sale_date,id");
    for(const row of sales.rows){
      const saleId=String(row.id||"");
      if(saleIdsWithCanje.has(saleId)){skipped++;continue;}
      const source=isRecord(row.data?.redemptionItems)?row.data.redemptionItems:{};
      const requirements=Object.fromEntries(redemptionItemIds.map(itemId=>[itemId,Math.max(0,Math.floor(Number(source[itemId])||0))]));
      if(!Object.values(requirements).some(Number)){skipped++;continue;}
      subtract(String(row.market_id),requirements,`venta ${saleId}`);
      canjesProcessed++;
    }
    const tastings=await db.query("SELECT id,market_id,quantity FROM inventory_movements WHERE kind='DEGUSTACION' ORDER BY movement_date,id");
    for(const row of tastings.rows){
      const quantity=Math.max(0,Math.floor(Number(row.quantity)||0));
      if(!quantity){skipped++;continue;}
      subtract(String(row.market_id),{PANETON_900G:quantity},`degustación ${row.id}`);
      tastingsProcessed++;
    }
    const now=new Date().toISOString();
    for(const [warehouseId,stock] of baseByWarehouse){
      await db.query("UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true),updated_at=now() WHERE id=$1",[warehouseId,stock]);
      const movement={id:`ALM-REBUILD-${randomUUID()}`,warehouseId,kind:"RECONSTRUCCION_CONSUMOS",itemId:"MULTI",quantity:0,actorId:actor.id,date:now,stock};
      await db.query("INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[movement.id,warehouseId,movement.kind,"MULTI",0,actor.id,now,movement]);
    }
    await db.query("COMMIT");
    res.json({warehousesRebuilt:baseByWarehouse.size,explicitAdjustmentsApplied,transfersProcessed,canjesProcessed,tastingsProcessed,skipped});
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>undefined);
    req.log.error({err:error},"Unable to rebuild warehouse consumption history");
    res.status(409).json({message:error instanceof Error?error.message:"No se pudo reconstruir el stock histórico."});
  } finally { db.release(); }
});

router.post("/app-storage/warehouses/regularize-puno-without-canje", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede regularizar ventas de Juliaca y Puno." });
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await lockInventoryLedger(db as unknown as QueryClient);

    const marketsResult = await db.query("SELECT id,data FROM markets");
    const punoMarketIds = marketsResult.rows
      // Juliaca y Puno nunca debieron tener canje: se anulan todos sus canjes históricos.
      // (VEGA - BELAUNDE tiene canje y no se toca.)
      .filter((row) => isRecord(row.data) && noCanjeLocationZone(row.data) !== null)
      .map((row) => String(row.id));
    if (!punoMarketIds.length) {
      await db.query("COMMIT");
      res.json({ salesRegularized: 0, restoredItems: 0, markets: 0 });
      return;
    }

    const salesResult = await db.query(
      "SELECT id,market_id,promoter_id,data FROM sales WHERE market_id = ANY($1::text[]) ORDER BY sale_date,id FOR UPDATE",
      [punoMarketIds],
    );
    let salesRegularized = 0;
    let restoredItems = 0;

    for (const row of salesResult.rows) {
      const saleId = String(row.id);
      const saleData = isRecord(row.data) ? row.data : {};
      const movementPrefix = `CAN-${saleId}-`;
      const canjeMovements = await db.query(
        "SELECT item_id,quantity FROM inventory_movements WHERE kind='CANJE' AND left(id,length($1))=$1 FOR UPDATE",
        [movementPrefix],
      );
      const hadCanje =
        hasRedemptionConsumption(saleData) ||
        canjeMovements.rows.some((movement) => Math.max(0, Number(movement.quantity) || 0) > 0);
      if (!hadCanje) continue;

      const restoredLinked = await restoreWarehouseStockMovements(
        db as unknown as QueryClient,
        `SALE:${saleId}`,
        actor.id,
      );
      restoredItems += restoredLinked;

      if (!restoredLinked) {
        const alreadyLegacyRestored = await db.query(
          "SELECT 1 FROM warehouse_movements WHERE data->>'referenceId'=$1 AND kind='PUNO_CANJE_DEVOLUCION' LIMIT 1",
          [`PUNO-CANJE:${saleId}`],
        );
        if (!alreadyLegacyRestored.rows.length) {
          const requirements: Record<string, number> = Object.fromEntries(
            redemptionItemIds.map((itemId) => [itemId, 0]),
          );
          if (canjeMovements.rows.length) {
            for (const movement of canjeMovements.rows) {
              const itemId = String(movement.item_id || "");
              if (!Object.prototype.hasOwnProperty.call(requirements, itemId)) continue;
              requirements[itemId] += Math.max(0, Math.floor(Number(movement.quantity) || 0));
            }
          } else if (isRecord(saleData.redemptionItems)) {
            for (const itemId of redemptionItemIds)
              requirements[itemId] = Math.max(0, Math.floor(Number(saleData.redemptionItems[itemId]) || 0));
          }

          const entries = Object.entries(requirements).filter(([, quantity]) => quantity > 0);
          if (entries.length) {
            const warehouse = await warehouseForMarket(db as unknown as QueryClient, String(row.market_id));
            const locked = await db.query("SELECT id,stock FROM warehouses WHERE id=$1 FOR UPDATE", [warehouse.id]);
            const stock = isRecord(locked.rows[0]?.stock) ? { ...locked.rows[0].stock } : {};
            const now = new Date().toISOString();
            for (const [itemId, quantity] of entries) {
              stock[itemId] = Math.max(0, Number(stock[itemId]) || 0) + quantity;
              const movement = {
                id: `ALM-PUNO-REST-${randomUUID()}`,
                warehouseId: String(warehouse.id),
                marketId: String(row.market_id),
                kind: "PUNO_CANJE_DEVOLUCION",
                itemId,
                quantity,
                actorId: actor.id,
                referenceId: `PUNO-CANJE:${saleId}`,
                saleId,
                date: now,
              };
              await db.query(
                "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
                [movement.id, warehouse.id, movement.kind, itemId, quantity, actor.id, now, movement],
              );
              restoredItems += 1;
            }
            await db.query(
              "UPDATE warehouses SET stock=$2,data=jsonb_set(COALESCE(data,'{}'::jsonb),'{stock}',$2::jsonb,true),updated_at=now() WHERE id=$1",
              [warehouse.id, stock],
            );
          }
        }
      }

      await db.query(
        "DELETE FROM inventory_movements WHERE kind='CANJE' AND left(id,length($1))=$1",
        [movementPrefix],
      );

      const cleanSale = {
        ...stripCanjeFromSale(saleData),
        updatedAt: new Date().toISOString(),
        punoCanjeRegularizedAt: new Date().toISOString(),
        punoCanjeRegularizedBy: actor.id,
      };
      await db.query(
        "UPDATE sales SET exchange_photo=NULL,data=$2,record_updated_at=now(),updated_at=now() WHERE id=$1",
        [saleId, cleanSale],
      );
      salesRegularized += 1;
    }

    const approvals = await db.query(
      "SELECT id,data FROM trade_approvals WHERE market_id = ANY($1::text[]) FOR UPDATE",
      [punoMarketIds],
    );
    for (const approval of approvals.rows) {
      const data = isRecord(approval.data) ? approval.data : {};
      const sale = isRecord(data.sale) ? data.sale : null;
      if (!sale || !hasRedemptionConsumption(sale)) continue;
      const cleanData = { ...data, sale: stripCanjeFromSale(sale) };
      await db.query("UPDATE trade_approvals SET data=$2,updated_at=now() WHERE id=$1", [approval.id, cleanData]);
    }

    await db.query("COMMIT");
    res.json({ salesRegularized, restoredItems, markets: punoMarketIds.length });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to regularize Puno sales without canje");
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudieron regularizar las ventas de Juliaca y Puno." });
  } finally {
    db.release();
  }
});

// Corrección masiva: ventas de una versión Nueva (ej. Tradicional nueva) registradas con Batea que nunca se
// descontó del Almacén (el almacén no tenía Batea). Se pasan a su versión Antigua según las planchas vendidas:
// se devuelve al Almacén lo que descontaron y se descuenta el canje de la Antigua. { apply:false } = vista previa.
router.post("/app-storage/warehouses/regularize-nueva-sin-batea", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede corregir estas ventas." });
  const apply = req.body?.apply === true;
  const requestedPrograms: string[] = Array.isArray(req.body?.programs)
    ? (req.body.programs as unknown[]).map((program) => canjeCode(program)).filter(Boolean)
    : ["EXCEPCIONAL_BATEAS"];
  const programs = requestedPrograms.filter((program) => {
    const def = programById(program);
    return Boolean(def?.fallbackId && programById(def.fallbackId));
  });
  if (!programs.length) return void res.status(400).json({ message: "Elige al menos una dinámica Nueva." });
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await lockInventoryLedger(db as unknown as QueryClient);
    const salesResult = await db.query(
      `SELECT s.id, s.market_id, s.promoter_id, s.data, m.name AS market_name
       FROM sales s LEFT JOIN markets m ON m.id = s.market_id
       WHERE s.data->>'canjeProgram' = ANY($1::text[])
         AND s.data->>'mode' = 'PLANCHAS'
         AND (s.data->>'bonus' ILIKE '%Batea%'
              OR COALESCE(NULLIF(s.data->'redemptionRuleSnapshot'->'items'->>'BATEA','')::numeric, 0) > 0)
         AND NOT EXISTS (SELECT 1 FROM warehouse_movements mv
                         WHERE mv.data->>'referenceId' = 'SALE:' || s.id AND mv.item_id = 'BATEA' AND mv.quantity < 0)
       ORDER BY s.sale_date, s.id
       FOR UPDATE OF s`,
      [programs],
    );
    const rulesResult = await db.query(
      `SELECT id,code,name,min_quantity,max_quantity,min_exclusive,items,accessory,data
       FROM redemption_rules
       WHERE status='ACTIVO' AND sale_mode='PLANCHAS' AND quantity_basis='PLANCHAS'
         AND accessory='NINGUNO' AND cardinality(eligible_skus)=0`,
    );
    const names = itemNames();
    const results: Array<Record<string, unknown>> = [];
    let corrected = 0;
    let skipped = 0;
    for (const row of salesResult.rows) {
      const saleId = String(row.id);
      const sale = isRecord(row.data) ? row.data : {};
      const fromProgram = canjeProgramOf(sale);
      const toProgram = programById(fromProgram)?.fallbackId || DEFAULT_PROGRAM_ID;
      const planchas = numeric(sale, "planchas");
      const rule = rulesResult.rows.find((candidate) => {
        if (ruleProgramId({ data: candidate.data }) !== toProgram) return false;
        const min = Number(candidate.min_quantity) || 0;
        const max = candidate.max_quantity === null ? null : Number(candidate.max_quantity);
        return (candidate.min_exclusive ? planchas > min : planchas >= min) && (max === null || planchas <= max);
      });
      const factor = legacyCanjeMultiplier({ ...sale, canjeProgram: toProgram }, "PLANCHAS", planchas);
      const ruleItems = rule && isRecord(rule.items) ? rule.items : {};
      const items: Record<string, number> = {};
      for (const itemId of redemptionItemIds) {
        const qty = Math.max(0, Math.floor(Number(ruleItems[itemId]) || 0)) * factor;
        if (qty) items[itemId] = qty;
      }
      const label = describeItems(items, names);
      const base = {
        id: saleId,
        date: value(sale, "date"),
        market: String(row.market_name || row.market_id || ""),
        planchas,
        from: programFullLabel(fromProgram),
        to: programFullLabel(toProgram),
        before: value(sale, "bonus") || "Sin canje",
        after: label || "Sin canje",
      };
      if (!rule || !label) {
        skipped += 1;
        results.push({ ...base, status: "OMITIDA", detail: `No hay escala de ${programFullLabel(toProgram)} para ${planchas} planchas.` });
        continue;
      }
      if (!apply) {
        results.push({ ...base, status: "PENDIENTE" });
        continue;
      }
      await db.query("SAVEPOINT regularize_sale");
      try {
        await restoreWarehouseStockMovements(db as unknown as QueryClient, `SALE:${saleId}`, actor.id);
        await applyWarehouseStockMovement(
          db as unknown as QueryClient,
          String(row.market_id),
          items,
          "CANJE",
          String(row.promoter_id || actor.id),
          `SALE:${saleId}`,
        );
        const now = new Date().toISOString();
        const updated = {
          ...sale,
          canjeProgram: toProgram,
          bonus: label,
          redemptionCount: 1,
          redemptionItems: items,
          planchaAccessory: "NINGUNO",
          redemptionRuleId: String(rule.id),
          redemptionRuleCode: String(rule.code),
          redemptionRuleName: String(rule.name),
          redemptionRuleSnapshot: { code: rule.code, name: rule.name, items: ruleItems, accessory: "NINGUNO", appliedFactor: factor },
          bateaRegularizedAt: now,
          bateaRegularizedBy: actor.id,
          bateaRegularizedFrom: { canjeProgram: fromProgram, bonus: value(sale, "bonus") || null },
          updatedAt: now,
        };
        await db.query(
          "UPDATE sales SET redemption_rule_id=$2,data=$3,record_updated_at=now(),updated_at=now() WHERE id=$1",
          [saleId, String(rule.id), updated],
        );
        const movementPrefix = `CAN-${saleId}-`;
        await db.query("DELETE FROM inventory_movements WHERE kind='CANJE' AND left(id,length($1))=$1", [movementPrefix]);
        for (const [itemId, quantity] of Object.entries(items)) {
          const movement = {
            id: `${movementPrefix}${itemId}`, marketId: String(row.market_id), kind: "CANJE", itemId, quantity,
            actorId: String(row.promoter_id || actor.id), actorName: "Promotor", promoterId: String(row.promoter_id || ""),
            date: now, status: "SINCRONIZADA",
          };
          await db.query(
            `INSERT INTO inventory_movements (id,market_id,kind,item_id,quantity,actor_id,movement_date,status,data,record_updated_at)
             VALUES ($1,$2,'CANJE',$3,$4,$5,$6,'SINCRONIZADA',$7,$8)`,
            [movement.id, movement.marketId, itemId, quantity, movement.actorId, now, movement, now],
          );
        }
        await db.query("RELEASE SAVEPOINT regularize_sale");
        corrected += 1;
        results.push({ ...base, status: "CORREGIDA" });
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT regularize_sale");
        skipped += 1;
        results.push({ ...base, status: "OMITIDA", detail: error instanceof Error ? error.message : "No se pudo corregir." });
      }
    }
    await db.query("COMMIT");
    if (apply && corrected) bumpDataVersion();
    res.json({ apply, programs, found: salesResult.rows.length, corrected, skipped, sales: results });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to regularize nueva sales without Batea");
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudieron corregir las ventas." });
  } finally {
    db.release();
  }
});

router.post("/app-storage/warehouses/regularize-september-zero-closures", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) {
    res.status(403).json({
      message: "Solo Admin o Analista puede regularizar cierres históricos.",
    });
    return;
  }

  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await lockInventoryLedger(db as unknown as QueryClient);

    const closures = await db.query(
      `SELECT sc.id,sc.promoter_id,sc.market_id,sc.client_id,sc.closure_date,sc.data
         FROM session_closures sc
        WHERE sc.closure_date >= '2026-09-14T00:00:00.000-05:00'::timestamptz
          AND sc.closure_date <= '2026-09-30T23:59:59.999-05:00'::timestamptz
          AND COALESCE(sc.tasting_used,0)=0
          AND NOT EXISTS (
            SELECT 1
              FROM inventory_movements im
             WHERE im.kind='DEGUSTACION'
               AND im.market_id=sc.market_id
               AND COALESCE(im.data->>'promoterId',im.data->>'actorId','')=sc.promoter_id
               AND im.movement_date BETWEEN sc.closure_date - interval '1 minute'
                                        AND sc.closure_date + interval '1 minute'
          )
        ORDER BY sc.closure_date,sc.id
        FOR UPDATE`,
    );

    let regularized = 0;
    const byWarehouse: Record<string, number> = {};

    for (const row of closures.rows) {
      const closureId = String(row.id || "");
      const promoterId = String(row.promoter_id || "");
      const marketId = String(row.market_id || "");
      const closureDate = new Date(String(row.closure_date)).toISOString();
      if (!closureId || !promoterId || !marketId || !closureDate) {
        throw new Error(`Cierre histórico incompleto: ${closureId || "sin id"}.`);
      }

      const warehouse = await warehouseForMarket(
        db as unknown as QueryClient,
        marketId,
      );
      const warehouseId = String(warehouse.id || "");
      const warehouseName = String(warehouse.name || warehouseId);
      byWarehouse[warehouseName] = (byWarehouse[warehouseName] || 0) + 1;

      const movementId = `REG-SEP26-${closureId}`;
      const existingMovement = await db.query(
        "SELECT 1 FROM inventory_movements WHERE id=$1 LIMIT 1",
        [movementId],
      );
      if (existingMovement.rows.length) continue;

      await applyWarehouseStockMovement(
        db as unknown as QueryClient,
        marketId,
        { PANETON_900G: 1 },
        "DEGUSTACION",
        promoterId,
        `DEGUSTACION:${movementId}`,
      );

      const movement: StoredRecord = {
        id: movementId,
        marketId,
        kind: "DEGUSTACION",
        degustacionProductId: "PANETON_900G",
        degustacionProductLabel: "Panetón 900 g",
        quantity: 1,
        actorId: promoterId,
        promoterId,
        date: closureDate,
        status: "SINCRONIZADA",
        regularization: "CIERRES_0_2026-09-14_2026-09-30",
        regularizedBy: actor.id,
        closureId,
        updatedAt: new Date().toISOString(),
      };
      await upsertRecord(
        db as unknown as QueryClient,
        "movements",
        movement,
      );

      await recalculateDegustacionClosure(
        db as unknown as QueryClient,
        promoterId,
        marketId,
        closureDate,
      );
      regularized += 1;
    }

    await db.query("COMMIT");
    res.json({
      regularized,
      startDate: "2026-09-14",
      endDate: "2026-09-30",
      productId: "PANETON_900G",
      quantityPerClosure: 1,
      leadsPerClosure: 80,
      byWarehouse,
      snapshot: await readSnapshot(),
    });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error(
      { err: error },
      "Unable to regularize September closures with zero tasting",
    );
    res.status(409).json({
      message:
        error instanceof Error
          ? error.message
          : "No se pudieron regularizar los cierres de septiembre.",
    });
  } finally {
    db.release();
  }
});


router.get("/app-storage/transfers", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) {
    res.status(403).json({ message: "Solo Admin o Analista puede consultar traslados." });
    return;
  }
  try {
    const result = await pool.query(
      `SELECT t.id,t.source_warehouse_id,t.destination_warehouse_id,t.items,t.note,t.status,
              t.actor_id,t.transfer_date,t.data,t.created_at,t.updated_at,
              ws.name AS source_warehouse_name,wd.name AS destination_warehouse_name
         FROM transfers t
         JOIN warehouses ws ON ws.id=t.source_warehouse_id
         JOIN warehouses wd ON wd.id=t.destination_warehouse_id
        ORDER BY t.transfer_date DESC,t.created_at DESC`,
    );
    res.json({
      transfers: result.rows.map((row) => ({
        id: String(row.id),
        sourceWarehouseId: String(row.source_warehouse_id),
        sourceWarehouseName: String(row.source_warehouse_name),
        destinationWarehouseId: String(row.destination_warehouse_id),
        destinationWarehouseName: String(row.destination_warehouse_name),
        items: isRecord(row.items) ? row.items : {},
        note: row.note || "",
        status: row.status,
        actorId: row.actor_id,
        date: new Date(row.transfer_date).toISOString(),
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
      })),
    });
  } catch (error) {
    req.log.error({ err: error }, "Unable to read transfers");
    res.status(500).json({ message: "No se pudieron leer los traslados." });
  }
});

router.post("/app-storage/transfers", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) {
    res.status(403).json({ message: "Solo Admin o Analista puede registrar traslados." });
    return;
  }
  const input = isRecord(req.body?.transfer) ? req.body.transfer : {};
  const sourceWarehouseId = value(input, "sourceWarehouseId");
  const destinationWarehouseId = value(input, "destinationWarehouseId");
  const items = normalizeTransferItems(input.items);
  const note = value(input, "note");
  const transferDateRaw = value(input, "date");
  const transferDate = transferDateRaw
    ? new Date(transferDateRaw).toISOString()
    : new Date().toISOString();
  const id = value(input, "id") || `TRS-${randomUUID()}`;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const duplicate = await db.query("SELECT 1 FROM transfers WHERE id=$1 LIMIT 1", [id]);
    if (duplicate.rows.length) throw new Error("Ya existe un traslado con ese código.");
    await applyWarehouseTransfer(
      db as unknown as QueryClient,
      id,
      sourceWarehouseId,
      destinationWarehouseId,
      items,
      actor.id,
      transferDate,
    );
    const data = {
      id,
      sourceWarehouseId,
      destinationWarehouseId,
      items,
      note,
      status: "ACTIVO",
      actorId: actor.id,
      date: transferDate,
    };
    await db.query(
      `INSERT INTO transfers(id,source_warehouse_id,destination_warehouse_id,items,note,status,actor_id,transfer_date,data)
       VALUES($1,$2,$3,$4,$5,'ACTIVO',$6,$7,$8)`,
      [id, sourceWarehouseId, destinationWarehouseId, items, note || null, actor.id, transferDate, data],
    );
    await db.query("COMMIT");
    res.status(201).json({ transfer: data });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to create transfer");
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo registrar el traslado.",
    });
  } finally {
    db.release();
  }
});

router.put("/app-storage/transfers/:id", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) {
    res.status(403).json({ message: "Solo Admin o Analista puede editar traslados." });
    return;
  }
  const id = String(req.params.id || "").trim();
  const input = isRecord(req.body?.transfer) ? req.body.transfer : {};
  const sourceWarehouseId = value(input, "sourceWarehouseId");
  const destinationWarehouseId = value(input, "destinationWarehouseId");
  const items = normalizeTransferItems(input.items);
  const note = value(input, "note");
  const transferDateRaw = value(input, "date");
  const transferDate = transferDateRaw
    ? new Date(transferDateRaw).toISOString()
    : new Date().toISOString();
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const currentResult = await db.query(
      "SELECT id,source_warehouse_id,destination_warehouse_id,items,status FROM transfers WHERE id=$1 FOR UPDATE",
      [id],
    );
    const current = currentResult.rows[0];
    if (!current) throw new Error("El traslado no existe.");
    if (current.status !== "ACTIVO") throw new Error("Un traslado anulado no puede editarse.");
    await reverseWarehouseTransfer(db as unknown as QueryClient, current, actor.id);
    await applyWarehouseTransfer(
      db as unknown as QueryClient,
      id,
      sourceWarehouseId,
      destinationWarehouseId,
      items,
      actor.id,
      transferDate,
    );
    const data = {
      id,
      sourceWarehouseId,
      destinationWarehouseId,
      items,
      note,
      status: "ACTIVO",
      actorId: actor.id,
      date: transferDate,
      editedAt: new Date().toISOString(),
    };
    await db.query(
      `UPDATE transfers
          SET source_warehouse_id=$2,destination_warehouse_id=$3,items=$4,note=$5,
              actor_id=$6,transfer_date=$7,data=$8,updated_at=now()
        WHERE id=$1`,
      [id, sourceWarehouseId, destinationWarehouseId, items, note || null, actor.id, transferDate, data],
    );
    await db.query("COMMIT");
    res.json({ transfer: data });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to update transfer");
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo editar el traslado.",
    });
  } finally {
    db.release();
  }
});

router.delete("/app-storage/transfers/:id", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) {
    res.status(403).json({ message: "Solo Admin o Analista puede eliminar traslados." });
    return;
  }
  const id = String(req.params.id || "").trim();
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const currentResult = await db.query(
      "SELECT id,source_warehouse_id,destination_warehouse_id,items,status,data FROM transfers WHERE id=$1 FOR UPDATE",
      [id],
    );
    const current = currentResult.rows[0];
    if (!current) throw new Error("El traslado no existe.");
    if (current.status !== "ACTIVO") throw new Error("El traslado ya está anulado.");
    await reverseWarehouseTransfer(db as unknown as QueryClient, current, actor.id);
    const currentData = isRecord(current.data) ? current.data : {};
    const data = {
      ...currentData,
      status: "ANULADO",
      cancelledAt: new Date().toISOString(),
      cancelledBy: actor.id,
    };
    await db.query(
      "UPDATE transfers SET status='ANULADO',data=$2,updated_at=now() WHERE id=$1",
      [id, data],
    );
    await db.query("COMMIT");
    res.json({ id, status: "ANULADO" });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to cancel transfer");
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo eliminar el traslado.",
    });
  } finally {
    db.release();
  }
});

function normalizeRedemptionRuleRow(row: Record<string, unknown>) {
  const data = isRecord(row.data) ? row.data : {};
  return {
    ...data,
    id: String(row.id || ""),
    code: String(row.code || ""),
    name: String(row.name || ""),
    saleMode: String(row.sale_mode || "PLANCHAS"),
    quantityBasis: String(row.quantity_basis || "PLANCHAS"),
    minQuantity: Number(row.min_quantity || 0),
    maxQuantity:
      row.max_quantity === null || row.max_quantity === undefined
        ? null
        : Number(row.max_quantity),
    minExclusive: Boolean(row.min_exclusive),
    repeatable: Boolean(row.repeatable),
    stepQuantity:
      row.step_quantity === null || row.step_quantity === undefined
        ? null
        : Number(row.step_quantity),
    eligibleSkus: Array.isArray(row.eligible_skus) ? row.eligible_skus : [],
    accessory: String(row.accessory || "NINGUNO"),
    items: isRecord(row.items) ? row.items : {},
    validFrom: row.valid_from ? new Date(String(row.valid_from)).toISOString() : null,
    validTo: row.valid_to ? new Date(String(row.valid_to)).toISOString() : null,
    priority: Number(row.priority || 100),
    status: String(row.status || "ACTIVO"),
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : undefined,
  };
}

// ---------------------------------------------------------------- Módulo Dinámicas
function canjeCatalogPayload() {
  return {
    programs: canjePrograms,
    items: canjeItemsCatalog,
    configs: Object.fromEntries(canjePrograms.map((program) => [program.id, programConfigOf(program.id)])),
  };
}
router.get("/app-storage/canje-catalog", async (_req, res): Promise<void> => {
  try {
    await refreshCanjeCatalog();
    res.json(canjeCatalogPayload());
  } catch (error) {
    console.error("Unable to read canje catalog", error);
    res.status(500).json({ message: "No se pudieron leer las dinámicas de canje." });
  }
});

// Crear o editar un producto de canje (se agrega al stock de los almacenes).
router.post("/app-storage/canje-items", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede administrar los productos de canje." });
  const input = isRecord(req.body?.item) ? req.body.item : {};
  const name = value(input, "name").replace(/\s+/g, " ");
  const id = canjeCode(value(input, "id") || name);
  if (!id || !name) return void res.status(400).json({ message: "Escribe el nombre del producto de canje." });
  if (RESERVED_STOCK_KEYS.has(id)) return void res.status(400).json({ message: "Ese código está reservado para los Panetones." });
  const isNew = input.isNew === true;
  await refreshCanjeCatalog(true);
  const existing = canjeItemsCatalog.find((item) => item.id === id);
  if (isNew && existing) return void res.status(409).json({ message: `Ya existe el producto de canje ${existing.name} (${id}).` });
  const status = value(input, "status") === "INACTIVO" ? "INACTIVO" : "ACTIVO";
  if (status === "INACTIVO") {
    const users = canjePrograms.filter((program) => {
      const config = programConfigOf(program.id);
      const lists = [...Object.values(config.blocks), ...config.units.map((tier) => tier.items), config.minis.half, config.minis.full];
      return program.status === "ACTIVO" && lists.some((items) => Number(items[id]) > 0);
    });
    if (users.length)
      return void res.status(400).json({ message: `No se puede desactivar: lo usan ${users.map((program) => program.name).join(", ")}.` });
  }
  const item: CanjeItemDef = {
    id,
    name,
    status,
    order: Number.isFinite(Number(input.order)) && String(input.order).trim() !== "" ? Number(input.order) : existing?.order ?? (Math.max(0, ...canjeItemsCatalog.map((entry) => entry.order)) + 10),
  };
  try {
    await pool.query(
      "INSERT INTO canje_items (id,data,updated_at) VALUES ($1,$2,now()) ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()",
      [id, { ...item, updatedBy: actor.id, updatedAt: new Date().toISOString() }],
    );
    await refreshCanjeCatalog(true);
    bumpDataVersion();
    res.json(canjeCatalogPayload());
  } catch (error) {
    res.status(500).json({ message: error instanceof Error ? error.message : "No se pudo guardar el producto de canje." });
  }
});

// Crear o editar una dinámica: guarda sus datos y regenera sus tramos en la Tabla Canjes desde los bloques.
router.post("/app-storage/canje-programs", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede administrar las dinámicas." });
  await refreshCanjeCatalog(true);
  const body = isRecord(req.body) ? req.body : {};
  const isNew = body.isNew === true;
  const rawProgram = isRecord(body.program) ? body.program : {};
  const requestedId = canjeCode(value(rawProgram, "id") || (isNew ? value(rawProgram, "name") : ""));
  const current = programById(requestedId);
  if (isNew && current) return void res.status(409).json({ message: `Ya existe una dinámica con el código ${requestedId}.` });
  if (!isNew && !current) return void res.status(404).json({ message: "La dinámica no existe." });
  const program = normalizeProgramDef({ ...rawProgram, id: requestedId }, current || undefined);
  if (!program || !value(rawProgram, "name")) return void res.status(400).json({ message: "Escribe el nombre de la dinámica." });
  // "Venta sin canjes" sigue siendo sin canje: no se puede cambiar ese comportamiento.
  program.noCanje = Boolean(current?.noCanje);
  if (program.zones.mode === "MARKETS" ? !program.zones.markets?.length : program.zones.mode !== "ALL" && !program.zones.list.length)
    return void res.status(400).json({
      message: program.zones.mode === "MARKETS" ? "Elige al menos un mercado." : "Indica al menos una zona (ej. CUSCO).",
    });
  if (program.fallbackId && (program.fallbackId === program.id || !programById(program.fallbackId)))
    return void res.status(400).json({ message: "La dinámica de respaldo no es válida." });
  if (program.validFrom && program.validTo && program.validTo < program.validFrom)
    return void res.status(400).json({ message: "La vigencia final no puede ser anterior a la inicial." });
  const config = program.noCanje ? EMPTY_PROGRAM_CONFIG : normalizeProgramConfig(body.config);
  const errors = programConfigErrors(config);
  if (errors.length) return void res.status(400).json({ message: errors.join(" ") });
  const knownItems = new Set(canjeItemsCatalog.map((item) => item.id));
  const usedItems = new Set(
    [...Object.values(config.blocks), ...config.units.map((tier) => tier.items), config.minis.half, config.minis.full].flatMap((items) => Object.keys(items)),
  );
  const unknown = [...usedItems].filter((itemId) => !knownItems.has(itemId));
  if (unknown.length) return void res.status(400).json({ message: `Productos de canje no registrados: ${unknown.join(", ")}.` });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existingResult = await client.query(
      `SELECT id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,repeatable,
              step_quantity,eligible_skus,accessory,items,valid_from,valid_to,priority,status,data
       FROM redemption_rules FOR UPDATE`,
    );
    const existing = existingResult.rows.map(ruleRowFromDb).filter((rule) => rule.program === program.id);
    const generated = generateProgramRules(program, config, existing);
    if (!program.noCanje && !generated.length) {
      await client.query("ROLLBACK");
      return void res.status(400).json({ message: "La dinámica debe dar al menos un canje (bloques, unidades o minis)." });
    }
    const takenCodes = new Set(existingResult.rows.filter((row) => !generated.some((rule) => rule.id === row.id)).map((row) => String(row.code)));
    for (const rule of generated) {
      let code = rule.code;
      for (let suffix = 2; takenCodes.has(code); suffix += 1) code = `${rule.code}_${suffix}`;
      takenCodes.add(code);
      await client.query(
        `INSERT INTO redemption_rules
          (id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
           repeatable,step_quantity,eligible_skus,accessory,items,valid_from,valid_to,priority,status,data,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,null,null,$14,'ACTIVO',$15,now())
         ON CONFLICT(id) DO UPDATE SET
           code=EXCLUDED.code,name=EXCLUDED.name,sale_mode=EXCLUDED.sale_mode,quantity_basis=EXCLUDED.quantity_basis,
           min_quantity=EXCLUDED.min_quantity,max_quantity=EXCLUDED.max_quantity,min_exclusive=EXCLUDED.min_exclusive,
           repeatable=EXCLUDED.repeatable,step_quantity=EXCLUDED.step_quantity,eligible_skus=EXCLUDED.eligible_skus,
           accessory=EXCLUDED.accessory,items=EXCLUDED.items,valid_from=null,valid_to=null,priority=EXCLUDED.priority,
           status='ACTIVO',data=EXCLUDED.data,updated_at=now()`,
        [
          rule.id, code, rule.name, rule.saleMode, rule.quantityBasis, rule.minQuantity, rule.maxQuantity, rule.minExclusive,
          rule.repeatable, rule.stepQuantity, rule.eligibleSkus, rule.accessory, rule.items, rule.priority,
          { program: program.id, description: rule.description, generated: true, updatedBy: actor.id, updatedAt: new Date().toISOString() },
        ],
      );
    }
    // Tramos que ya no existen en la dinámica: se desactivan (las ventas antiguas los siguen referenciando).
    const keep = generated.map((rule) => rule.id);
    const stale = existing.filter((rule) => rule.status === "ACTIVO" && !keep.includes(rule.id)).map((rule) => rule.id);
    if (stale.length)
      await client.query("UPDATE redemption_rules SET status='INACTIVO',updated_at=now() WHERE id = ANY($1::text[])", [stale]);
    await client.query(
      "INSERT INTO canje_programs (id,data,updated_at) VALUES ($1,$2,now()) ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()",
      // marketsVersion: lo que se guarda aquí manda; el servidor no vuelve a sumar mercados de fábrica.
      [program.id, { ...program, marketsVersion: DEFAULT_PROGRAM_MARKETS_VERSION, updatedBy: actor.id, updatedAt: new Date().toISOString() }],
    );
    // El color es del grupo: las otras versiones (ej. Tradicional nueva / antigua) toman el mismo.
    if (program.color)
      for (const sibling of canjePrograms.filter((entry) => entry.groupId === program.groupId && entry.id !== program.id))
        await client.query(
          "INSERT INTO canje_programs (id,data,updated_at) VALUES ($1,$2,now()) ON CONFLICT (id) DO UPDATE SET data=canje_programs.data || jsonb_build_object('color',$3::text), updated_at=now()",
          [sibling.id, { ...sibling, color: program.color }, program.color],
        );
    await client.query("COMMIT");
    await refreshCanjeCatalog(true);
    bumpDataVersion();
    res.json({ ...canjeCatalogPayload(), saved: program.id, rulesSaved: generated.length, rulesDisabled: stale.length });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudo guardar la dinámica." });
  } finally {
    client.release();
  }
});

router.get("/app-storage/redemption-rules", async (_req, res): Promise<void> => {
  try {
    const result = await pool.query(
      `SELECT id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,
              min_exclusive,repeatable,step_quantity,eligible_skus,accessory,
              items,valid_from,valid_to,priority,status,data,updated_at
       FROM redemption_rules
       ORDER BY priority,code`,
    );
    res.json({ rules: result.rows.map(normalizeRedemptionRuleRow) });
  } catch (error) {
    console.error("Unable to read redemption rules", error);
    res.status(500).json({ message: "No se pudieron leer las Escalas de Canje." });
  }
});

router.post("/app-storage/redemption-rules", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor)
    return void res.status(403).json({
      message: "Solo Admin o Analista puede administrar Escalas de Canje.",
    });
  const input = isRecord(req.body?.rule) ? req.body.rule : {};
  const id = value(input, "id") || `RR-${randomUUID()}`;
  const code = value(input, "code").toUpperCase().replace(/\s+/g, "_");
  const name = value(input, "name");
  const saleMode = value(input, "saleMode") === "UNIDADES" ? "UNIDADES" : "PLANCHAS";
  const quantityBasis = value(input, "quantityBasis") === "UNITS" ? "UNITS" : "PLANCHAS";
  const minQuantity = Math.max(0, Number(input.minQuantity) || 0);
  const maxRaw = input.maxQuantity;
  const maxQuantity =
    maxRaw === null || maxRaw === undefined || String(maxRaw).trim() === ""
      ? null
      : Math.max(0, Number(maxRaw) || 0);
  const accessory = ["NINGUNO", "MANDIL", "BATEA"].includes(value(input, "accessory"))
    ? value(input, "accessory")
    : "NINGUNO";
  const itemsSource = isRecord(input.items) ? input.items : {};
  const items = Object.fromEntries(
    redemptionItemIds.map((itemId) => [
      itemId,
      Math.max(0, Math.floor(Number(itemsSource[itemId]) || 0)),
    ]),
  );
  if (!code || !name || minQuantity <= 0)
    return void res.status(400).json({
      message: "Completa código, nombre y cantidad mínima de la escala.",
    });
  if (maxQuantity !== null && maxQuantity < minQuantity)
    return void res.status(400).json({
      message: "La cantidad máxima no puede ser menor que la mínima.",
    });
  if (!Object.values(items).some((quantity) => quantity > 0))
    return void res.status(400).json({
      message: "La escala debe bonificar al menos un producto.",
    });
  const eligibleSkus = Array.isArray(input.eligibleSkus)
    ? input.eligibleSkus
        .map((sku: unknown) => String(sku || "").trim())
        .filter(Boolean)
    : [];
  const validFrom = value(input, "validFrom") ? new Date(value(input, "validFrom")) : null;
  const validTo = value(input, "validTo") ? new Date(value(input, "validTo")) : null;
  if (validFrom && Number.isNaN(validFrom.getTime()))
    return void res.status(400).json({ message: "Vigencia desde no válida." });
  if (validTo && Number.isNaN(validTo.getTime()))
    return void res.status(400).json({ message: "Vigencia hasta no válida." });
  if (validFrom && validTo && validTo < validFrom)
    return void res.status(400).json({ message: "La vigencia final no puede ser anterior a la inicial." });

  const rule = {
    ...input,
    id,
    code,
    name,
    saleMode,
    quantityBasis,
    minQuantity,
    maxQuantity,
    minExclusive: Boolean(input.minExclusive),
    repeatable: Boolean(input.repeatable),
    stepQuantity:
      input.stepQuantity === null || input.stepQuantity === undefined || String(input.stepQuantity).trim() === ""
        ? null
        : Math.max(0, Number(input.stepQuantity) || 0),
    eligibleSkus,
    accessory,
    items,
    validFrom: validFrom?.toISOString() || null,
    validTo: validTo?.toISOString() || null,
    priority: Math.max(0, Math.floor(Number(input.priority) || 100)),
    status: value(input, "status") === "INACTIVO" ? "INACTIVO" : "ACTIVO",
    updatedAt: new Date().toISOString(),
    updatedBy: actor.id,
  };
  try {
    const result = await pool.query(
      `INSERT INTO redemption_rules
        (id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,min_exclusive,
         repeatable,step_quantity,eligible_skus,accessory,items,valid_from,valid_to,
         priority,status,data,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,now())
       ON CONFLICT(id) DO UPDATE SET
         code=EXCLUDED.code,name=EXCLUDED.name,sale_mode=EXCLUDED.sale_mode,
         quantity_basis=EXCLUDED.quantity_basis,min_quantity=EXCLUDED.min_quantity,
         max_quantity=EXCLUDED.max_quantity,min_exclusive=EXCLUDED.min_exclusive,
         repeatable=EXCLUDED.repeatable,step_quantity=EXCLUDED.step_quantity,
         eligible_skus=EXCLUDED.eligible_skus,accessory=EXCLUDED.accessory,
         items=EXCLUDED.items,valid_from=EXCLUDED.valid_from,valid_to=EXCLUDED.valid_to,
         priority=EXCLUDED.priority,status=EXCLUDED.status,data=EXCLUDED.data,updated_at=now()
       RETURNING id,code,name,sale_mode,quantity_basis,min_quantity,max_quantity,
                 min_exclusive,repeatable,step_quantity,eligible_skus,accessory,
                 items,valid_from,valid_to,priority,status,data,updated_at`,
      [
        id,code,name,saleMode,quantityBasis,minQuantity,maxQuantity,
        rule.minExclusive,rule.repeatable,rule.stepQuantity,eligibleSkus,accessory,
        items,rule.validFrom,rule.validTo,rule.priority,rule.status,rule,
      ],
    );
    await refreshCanjeCatalog(true);
    res.json({ rule: normalizeRedemptionRuleRow(result.rows[0]) });
  } catch (error) {
    res.status(409).json({
      message:
        error instanceof Error && /unique/i.test(error.message)
          ? "Ya existe una escala con ese código."
          : error instanceof Error
            ? error.message
            : "No se pudo guardar la Escala de Canje.",
    });
  }
});

router.delete("/app-storage/redemption-rules/:id", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor)
    return void res.status(403).json({
      message: "Solo Admin o Analista puede administrar Escalas de Canje.",
    });
  const id = String(req.params.id || "").trim();
  if (!id) return void res.status(400).json({ message: "Escala no válida." });
  try {
    const used = await pool.query(
      "SELECT 1 FROM sales WHERE data->>'redemptionRuleId'=$1 LIMIT 1",
      [id],
    );
    if (used.rows.length) {
      await pool.query(
        "UPDATE redemption_rules SET status='INACTIVO',updated_at=now() WHERE id=$1",
        [id],
      );
      res.json({ id, status: "INACTIVO", preservedHistory: true });
      return;
    }
    await pool.query("DELETE FROM redemption_rules WHERE id=$1", [id]);
    await refreshCanjeCatalog(true);
    res.json({ id, deleted: true });
  } catch (error) {
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo eliminar la escala.",
    });
  }
});

router.get("/app-storage/warehouses", async (req, res): Promise<void> => {
  try {
    const warehouses = await pool.query("SELECT data,stock,market_ids FROM warehouses ORDER BY name");
    const movements = await pool.query("SELECT data FROM warehouse_movements ORDER BY movement_date DESC,created_at DESC");
    // Admin, analista, supervisor y trade: todos los almacenes (sin cambios).
    // Promotor y coordinador: solo los almacenes de sus mercados. Cliente: ninguno.
    const scope = await dataScopeFor(req);
    let allowedWarehouseIds: Set<string> | null = null;
    if (scope.kind !== "full") {
      allowedWarehouseIds = new Set<string>();
      const scopeMarketIds = scope.kind === "client" ? [] : [...scope.marketIds];
      if (scopeMarketIds.length) {
        const scopeMarkets = await pool.query(
          "SELECT data->>'warehouseId' AS warehouse_id FROM markets WHERE id = ANY($1::text[])",
          [scopeMarketIds],
        );
        for (const row of scopeMarkets.rows) if (row.warehouse_id) allowedWarehouseIds.add(String(row.warehouse_id));
        for (const row of warehouses.rows) {
          const linked = Array.isArray(row.market_ids) ? row.market_ids.map(String) : [];
          const id = isRecord(row.data) ? value(row.data, "id") : "";
          if (id && linked.some((marketId: string) => scope.kind !== "client" && scope.marketIds.has(marketId)))
            allowedWarehouseIds.add(id);
        }
      }
    }
    const visibleWarehouses = warehouses.rows.filter(
      (row) => !allowedWarehouseIds || allowedWarehouseIds.has(isRecord(row.data) ? value(row.data, "id") : ""),
    );
    const visibleMovements = movements.rows.filter(
      (row) => !allowedWarehouseIds || (isRecord(row.data) && allowedWarehouseIds.has(value(row.data, "warehouseId"))),
    );
    res.json({
      warehouses: visibleWarehouses.map((row) => ({ ...(isRecord(row.data) ? row.data : {}), stock: isRecord(row.stock) ? row.stock : {}, marketIds: Array.isArray(row.market_ids) ? row.market_ids : [] })),
      movements: visibleMovements.map((row) => row.data),
    });
  } catch (error) {
    console.error("Unable to read warehouses", error);
    res.status(500).json({ message: "No se pudieron leer los almacenes." });
  }
});

router.post("/app-storage/warehouses", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede administrar almacenes." });
  const input = isRecord(req.body?.warehouse) ? req.body.warehouse : {};
  const id = value(input, "id") || `ALM-${randomUUID()}`;
  const name = value(input, "name").toUpperCase();
  const region = value(input, "region").toUpperCase();
  const department = value(input, "department").toUpperCase();
  const province = value(input, "province").toUpperCase();
  const district = value(input, "district").toUpperCase();
  if (!name || !region || !department || !province || !district)
    return void res.status(400).json({
      message: "Completa nombre, región, departamento, provincia y distrito del almacén.",
    });

  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const duplicate = await db.query(
      "SELECT id FROM warehouses WHERE UPPER(name)=UPPER($1) AND id<>$2 LIMIT 1",
      [name, id],
    );
    if (duplicate.rows.length)
      throw new Error("Ya existe otro almacén con ese nombre.");

    const existing = await db.query("SELECT stock FROM warehouses WHERE id=$1 FOR UPDATE", [id]);
    const stock = isRecord(existing.rows[0]?.stock) ? existing.rows[0].stock : {};
    const status = value(input, "status") === "INACTIVO" ? "INACTIVO" : "ACTIVO";

    // Existing market links remain operational; new links require an active warehouse.
    const warehouse = {
      ...input,
      id,
      name,
      region,
      department,
      province,
      district,
      marketIds: [],
      stock,
      status,
      updatedAt: new Date().toISOString(),
    };
    await db.query(
      `INSERT INTO warehouses(id,name,location,status,market_ids,stock,data)
       VALUES($1,$2,$3,$4,'{}'::text[],$5,$6)
       ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,location=EXCLUDED.location,status=EXCLUDED.status,data=EXCLUDED.data,updated_at=now()`,
      [id,name,[region,department,province,district].join(" / "),status,stock,warehouse],
    );
    await db.query("COMMIT");
    res.json({ warehouse });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudo guardar el almacén." });
  } finally {
    db.release();
  }
});

router.delete("/app-storage/warehouses/:id", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede eliminar almacenes." });
  const id = String(req.params.id || "").trim();
  if (!id) return void res.status(400).json({ message: "El almacén es obligatorio." });

  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const found = await db.query("SELECT stock FROM warehouses WHERE id=$1 FOR UPDATE", [id]);
    if (!found.rows.length) {
      await db.query("ROLLBACK");
      res.status(404).json({ message: "El almacén no existe." });
      return;
    }
    const linkedMarket = await db.query(
      "SELECT id FROM markets WHERE data->>'warehouseId'=$1 LIMIT 1",
      [id],
    );
    const legacyLinks = await db.query(
      "SELECT market_ids FROM warehouses WHERE id=$1",
      [id],
    );
    const legacyMarketIds = Array.isArray(legacyLinks.rows[0]?.market_ids)
      ? legacyLinks.rows[0].market_ids
      : [];
    if (linkedMarket.rows.length || legacyMarketIds.length)
      throw new Error("El almacén tiene Mercados asignados. Reasígnalos antes de eliminarlo.");

    const movement = await db.query(
      "SELECT 1 FROM warehouse_movements WHERE warehouse_id=$1 LIMIT 1",
      [id],
    );
    if (movement.rows.length)
      throw new Error("El almacén tiene historial de movimientos. Déjalo INACTIVO para conservar la trazabilidad.");

    const stock = isRecord(found.rows[0].stock) ? found.rows[0].stock : {};
    if (Object.values(stock).some((quantity) => Number(quantity) > 0))
      throw new Error("El almacén todavía tiene stock. No puede eliminarse.");

    await db.query("DELETE FROM warehouses WHERE id=$1", [id]);
    await db.query("COMMIT");
    res.json({ deleted: id });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo eliminar el almacén.",
    });
  } finally {
    db.release();
  }
});

router.put("/app-storage/warehouses/:id/import-stock", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede corregir stock importado." });
  const quantities = isRecord(req.body?.quantities) ? req.body.quantities : {};
  const allowed = warehouseStockItemIds;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const found = await db.query("SELECT stock,data FROM warehouses WHERE id=$1 FOR UPDATE", [req.params.id]);
    if (!found.rows[0]) throw new Error("El almacén no existe.");
    const stock = isRecord(found.rows[0].stock) ? { ...found.rows[0].stock } : {};
    const now = new Date().toISOString();
    for (const itemId of allowed) {
      if (!Object.prototype.hasOwnProperty.call(quantities,itemId)) continue;
      stock[itemId] = Math.max(0, Math.floor(Number(quantities[itemId]) || 0));
    }
    const movement = { id:`ALM-IMP-${randomUUID()}`,warehouseId:req.params.id,kind:"CORRECCION_IMPORTACION",quantities,actorId:actor.id,date:now };
    await db.query("INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[movement.id,req.params.id,movement.kind,"MULTI",0,actor.id,now,movement]);
    const data=isRecord(found.rows[0].data)?{...found.rows[0].data,stock,updatedAt:now}:{id:req.params.id,stock,updatedAt:now};
    await db.query("UPDATE warehouses SET stock=$2,data=$3,updated_at=now() WHERE id=$1",[req.params.id,stock,data]);
    await db.query("COMMIT");
    res.json({stock});
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>undefined);
    res.status(409).json({message:error instanceof Error?error.message:"No se pudo corregir el stock importado."});
  } finally { db.release(); }
});

router.get("/app-storage/warehouses/:id/initial-stock", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede consultar el stock inicial." });
  const allowed = warehouseStockItemIds;
  try {
    const found = await pool.query("SELECT id FROM warehouses WHERE id=$1 LIMIT 1", [req.params.id]);
    if (!found.rows[0]) return void res.status(404).json({ message: "El almacén no existe." });
    const initial = await pool.query(
      "SELECT item_id,SUM(quantity)::numeric AS quantity FROM warehouse_movements WHERE warehouse_id=$1 AND kind='CARGA_INICIAL' GROUP BY item_id",
      [req.params.id],
    );
    const adjustments = await pool.query(
      "SELECT item_id,SUM(quantity)::numeric AS quantity FROM warehouse_movements WHERE warehouse_id=$1 AND kind='AJUSTE_STOCK_INICIAL' GROUP BY item_id",
      [req.params.id],
    );
    const quantities: Record<string, number> = Object.fromEntries(allowed.map((itemId) => [itemId, 0]));
    for (const row of initial.rows) {
      const itemId = String(row.item_id);
      if (Object.prototype.hasOwnProperty.call(quantities, itemId))
        quantities[itemId] += Number(row.quantity) || 0;
    }
    for (const row of adjustments.rows) {
      const itemId = String(row.item_id);
      if (Object.prototype.hasOwnProperty.call(quantities, itemId))
        quantities[itemId] += Number(row.quantity) || 0;
    }
    for (const itemId of allowed) quantities[itemId] = Math.max(0, Math.floor(Number(quantities[itemId]) || 0));
    res.json({ quantities });
  } catch (error) {
    res.status(500).json({ message: error instanceof Error ? error.message : "No se pudo consultar el stock inicial." });
  }
});

router.put("/app-storage/warehouses/:id/initial-stock", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede modificar el stock inicial." });
  const quantities = isRecord(req.body?.quantities) ? req.body.quantities : {};
  const note = String(req.body?.note || "").trim().slice(0, 300);
  if (!note) return void res.status(400).json({ message: "Indica el motivo de la corrección del stock inicial." });
  const allowed = warehouseStockItemIds;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const found = await db.query("SELECT stock,data FROM warehouses WHERE id=$1 FOR UPDATE", [req.params.id]);
    if (!found.rows[0]) throw new Error("El almacén no existe.");
    const currentStock = isRecord(found.rows[0].stock) ? { ...found.rows[0].stock } : {};
    const initial = await db.query(
      "SELECT item_id,SUM(quantity)::numeric AS quantity FROM warehouse_movements WHERE warehouse_id=$1 AND kind='CARGA_INICIAL' GROUP BY item_id",
      [req.params.id],
    );
    const adjustments = await db.query(
      "SELECT item_id,SUM(quantity)::numeric AS quantity FROM warehouse_movements WHERE warehouse_id=$1 AND kind='AJUSTE_STOCK_INICIAL' GROUP BY item_id",
      [req.params.id],
    );
    const previous: Record<string, number> = Object.fromEntries(allowed.map((itemId) => [itemId, 0]));
    for (const row of initial.rows) {
      const itemId = String(row.item_id);
      if (Object.prototype.hasOwnProperty.call(previous, itemId)) previous[itemId] += Number(row.quantity) || 0;
    }
    for (const row of adjustments.rows) {
      const itemId = String(row.item_id);
      if (Object.prototype.hasOwnProperty.call(previous, itemId)) previous[itemId] += Number(row.quantity) || 0;
    }
    for (const itemId of allowed) previous[itemId] = Math.max(0, Math.floor(Number(previous[itemId]) || 0));

    // Solo cambian los productos enviados: los que no vienen (ej. no se mostraban en el formulario)
    // conservan su stock inicial. Antes se tomaban como 0 y se les restaba la diferencia.
    const requested: Record<string, number> = Object.fromEntries(
      allowed.map((itemId) => [
        itemId,
        Object.prototype.hasOwnProperty.call(quantities, itemId)
          ? Math.max(0, Math.floor(Number(quantities[itemId]) || 0))
          : previous[itemId],
      ]),
    );
    const deltas: Record<string, number> = {};
    let changed = 0;
    for (const itemId of allowed) {
      const delta = requested[itemId] - previous[itemId];
      deltas[itemId] = delta;
      if (!delta) continue;
      changed += Math.abs(delta);
    }
    if (!changed) throw new Error("No hay cambios en el stock inicial.");

    const now = new Date().toISOString();
    for (const itemId of allowed) {
      const delta = deltas[itemId];
      if (!delta) continue;
      const movement = {
        id: `ALM-INI-ADJ-${randomUUID()}`,
        warehouseId: req.params.id,
        kind: "AJUSTE_STOCK_INICIAL",
        itemId,
        quantity: delta,
        previousInitial: previous[itemId],
        correctedInitial: requested[itemId],
        actorId: actor.id,
        date: now,
        note,
        reason: "CORRECCION_STOCK_INICIAL",
      };
      await db.query(
        "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [movement.id, req.params.id, movement.kind, itemId, delta, actor.id, now, movement],
      );
    }
    const data = isRecord(found.rows[0].data)
      ? { ...found.rows[0].data, initialStock: requested, initialStockUpdatedAt: now, updatedAt: now }
      : { id: req.params.id, initialStock: requested, initialStockUpdatedAt: now, updatedAt: now };
    await db.query("UPDATE warehouses SET data=$2,updated_at=now() WHERE id=$1", [req.params.id, data]);
    await db.query("COMMIT");
    res.json({ stock: currentStock, initialStock: requested });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudo modificar el stock inicial." });
  } finally {
    db.release();
  }
});

// Regularizar degustación por Almacén: en un período, lo que los promotores
// declararon (y se descontó de este Almacén) se compara con lo que realmente se
// usó. El stock se ajusta solo por la diferencia (movimiento AJUSTE_DEGUSTACION).
const TASTING_ITEMS = ["PANETON_900G", "PANETON_85G"] as const;
function limaDayRange(from: string, to: string) {
  const valid = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(new Date(`${day}T00:00:00-05:00`).getTime());
  if (!valid(from) || !valid(to) || from > to) return null;
  const start = new Date(`${from}T00:00:00-05:00`);
  const end = new Date(`${to}T00:00:00-05:00`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}
async function warehouseTastingSummary(db: QueryClient, warehouseId: string, from: string, to: string) {
  const range = limaDayRange(from, to);
  if (!range) throw new Error("Período no válido.");
  const declared: Record<string, number> = { PANETON_900G: 0, PANETON_85G: 0 };
  const adjusted: Record<string, number> = { PANETON_900G: 0, PANETON_85G: 0 };
  const consumed = await db.query(
    `SELECT wm.item_id, COALESCE(SUM(-wm.quantity),0)::numeric AS quantity, COUNT(DISTINCT wm.data->>'referenceId')::int AS records
       FROM warehouse_movements wm
      WHERE wm.warehouse_id=$1 AND wm.kind='DEGUSTACION' AND wm.item_id = ANY($2::text[])
        AND wm.movement_date >= $3 AND wm.movement_date < $4
        AND NOT EXISTS (SELECT 1 FROM warehouse_movements r WHERE r.data->>'restoresMovementId'=wm.id)
      GROUP BY wm.item_id`,
    [warehouseId, [...TASTING_ITEMS], range.start, range.end],
  );
  let records = 0;
  for (const row of consumed.rows) {
    declared[String(row.item_id)] = Math.max(0, Number(row.quantity) || 0);
    records += Number(row.records) || 0;
  }
  const adjustments = await db.query(
    `SELECT wm.id, wm.item_id, wm.quantity, wm.actor_id, wm.movement_date, wm.data,
            COALESCE(u.data->>'name', wm.data->>'actorName', wm.actor_id) AS actor_name
       FROM warehouse_movements wm
       LEFT JOIN users u ON u.id = wm.actor_id
      WHERE wm.warehouse_id=$1 AND wm.kind='AJUSTE_DEGUSTACION'
        AND wm.data->>'periodFrom' >= $2 AND wm.data->>'periodTo' <= $3
      ORDER BY wm.movement_date DESC`,
    [warehouseId, from, to],
  );
  for (const row of adjustments.rows) adjusted[String(row.item_id)] += -(Number(row.quantity) || 0);
  return {
    from,
    to,
    declared,
    adjusted,
    registered: {
      PANETON_900G: declared.PANETON_900G + adjusted.PANETON_900G,
      PANETON_85G: declared.PANETON_85G + adjusted.PANETON_85G,
    },
    records,
    history: adjustments.rows.map((row) => ({
      id: row.id,
      itemId: row.item_id,
      quantity: Number(row.quantity) || 0,
      date: new Date(String(row.movement_date)).toISOString(),
      reason: value(isRecord(row.data) ? row.data : {}, "note"),
      actorName: String(row.actor_name || row.actor_id || ""),
    })),
  };
}

// Promotores activos que todavía no marcaron Entrada hoy (hora de Lima). Solo Admin/Analista.
// La app lo consulta cada hora de 7:00 a 19:00 para mostrar la alerta "Sin marcación hoy".
router.get("/app-storage/attendance/missing", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede ver la asistencia pendiente." });
  try {
    const now = new Date();
    const { day, hour, minute } = campaignDateParts(now);
    const bounds = campaignDayBounds(day);
    const promoters = await pool.query(
      `SELECT id,dni,role,data FROM users
        WHERE status='ACTIVO' AND role IN ('PROMOTOR','PROMOTOR ROTATIVO','PROMOTOR PERMANENTE')`,
    );
    const marked = await pool.query(
      `SELECT promoter_id,MIN(event_date) AS first_entry FROM attendance
        WHERE event_type='ENTRADA' AND event_date >= $1::timestamptz AND event_date <= $2::timestamptz
        GROUP BY promoter_id`,
      [bounds.start, bounds.end],
    );
    const markedIds = new Set(marked.rows.map((row) => String(row.promoter_id)));
    const assignments = await pool.query("SELECT promoter_id,market_ids FROM assignments");
    const marketIdsByPromoter = new Map<string, string[]>(
      assignments.rows.map((row) => [String(row.promoter_id), Array.isArray(row.market_ids) ? row.market_ids.map(String) : []]),
    );
    const markets = await pool.query("SELECT id,data FROM markets");
    const marketName = new Map<string, string>(
      markets.rows.map((row) => [String(row.id), value(isRecord(row.data) ? row.data : {}, "name") || String(row.id)]),
    );
    const missing = promoters.rows
      .filter((row) => !markedIds.has(String(row.id)))
      .map((row) => {
        const data = isRecord(row.data) ? row.data : {};
        const marketIds = marketIdsByPromoter.get(String(row.id)) || (value(data, "marketId") ? [value(data, "marketId")] : []);
        return {
          id: String(row.id),
          dni: String(row.dni || value(data, "dni")),
          name: value(data, "name") || String(row.id),
          role: value(data, "roleLabel") || String(row.role || ""),
          phone: value(data, "phone"),
          markets: marketIds.map((id) => marketName.get(id) || id),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
    res.json({
      day,
      time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      generatedAt: now.toISOString(),
      totalActive: promoters.rows.length,
      markedCount: promoters.rows.length - missing.length,
      missingCount: missing.length,
      missing,
    });
  } catch (error) {
    res.status(500).json({ message: error instanceof Error ? error.message : "No se pudo consultar la asistencia." });
  }
});

router.get("/app-storage/warehouses/:id/tasting-summary", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede regularizar degustaciones." });
  try {
    const found = await pool.query("SELECT id,name,stock FROM warehouses WHERE id=$1 LIMIT 1", [req.params.id]);
    if (!found.rows[0]) return void res.status(404).json({ message: "El almacén no existe." });
    const summary = await warehouseTastingSummary(
      pool as unknown as QueryClient,
      String(req.params.id),
      String(req.query.from || ""),
      String(req.query.to || ""),
    );
    res.json({ ...summary, stock: found.rows[0].stock || {} });
  } catch (error) {
    res.status(400).json({ message: error instanceof Error ? error.message : "No se pudo consultar la degustación." });
  }
});

router.post("/app-storage/warehouses/:id/tasting-regularize", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede regularizar degustaciones." });
  const input = isRecord(req.body) ? req.body : {};
  const from = value(input, "from");
  const to = value(input, "to");
  const note = value(input, "note").slice(0, 300);
  const real: Record<string, number> = {
    PANETON_900G: Number(input.paneton900g),
    PANETON_85G: Number(input.paneton85g),
  };
  if (!note) return void res.status(400).json({ message: "Indica el motivo de la regularización." });
  if (!limaDayRange(from, to)) return void res.status(400).json({ message: "Período no válido." });
  if (TASTING_ITEMS.some((itemId) => !Number.isInteger(real[itemId]) || real[itemId] < 0))
    return void res.status(400).json({ message: "Las cantidades usadas deben ser números enteros desde 0." });
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await lockInventoryLedger(db as unknown as QueryClient);
    const found = await db.query("SELECT id,name,stock,data FROM warehouses WHERE id=$1 FOR UPDATE", [req.params.id]);
    if (!found.rows[0]) throw new Error("El almacén no existe.");
    const summary = await warehouseTastingSummary(db as unknown as QueryClient, String(req.params.id), from, to);
    const stock = isRecord(found.rows[0].stock) ? { ...found.rows[0].stock } : {};
    const now = new Date().toISOString();
    const actorName = value(actor as unknown as StoredRecord, "name") || actor.id;
    const applied: Record<string, number> = {};
    for (const itemId of TASTING_ITEMS) {
      // diferencia > 0: se usó más de lo registrado → se descuenta; < 0 → se devuelve.
      const diff = real[itemId] - summary.registered[itemId];
      if (!diff) continue;
      const current = Math.max(0, Number(stock[itemId]) || 0);
      if (diff > current)
        throw new Error(`Stock insuficiente de ${itemId === "PANETON_900G" ? "Panetón 900 g" : "Panetón 85 g"} en ${found.rows[0].name}. Disponible: ${current}.`);
      stock[itemId] = current - diff;
      const movement = {
        id: `ALM-AJDEG-${randomUUID()}`,
        warehouseId: req.params.id,
        kind: "AJUSTE_DEGUSTACION",
        itemId,
        quantity: -diff,
        actorId: actor.id,
        actorName,
        date: now,
        note,
        periodFrom: from,
        periodTo: to,
        declared: summary.declared[itemId],
        previousAdjustments: summary.adjusted[itemId],
        realUsed: real[itemId],
      };
      await db.query(
        "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [movement.id, req.params.id, movement.kind, itemId, -diff, actor.id, now, movement],
      );
      applied[itemId] = -diff;
    }
    if (Object.keys(applied).length) {
      const data = isRecord(found.rows[0].data)
        ? { ...found.rows[0].data, stock, updatedAt: now }
        : { id: req.params.id, stock, updatedAt: now };
      await db.query("UPDATE warehouses SET stock=$2,data=$3,updated_at=now() WHERE id=$1", [req.params.id, stock, data]);
    }
    await db.query("COMMIT");
    bumpDataVersion();
    res.json({ stock, applied, changed: Object.keys(applied).length > 0 });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudo regularizar la degustación." });
  } finally {
    db.release();
  }
});

router.post("/app-storage/warehouses/:id/subtract-stock", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede restar stock." });
  const quantities = isRecord(req.body?.quantities) ? req.body.quantities : {};
  const note = String(req.body?.note || "").trim().slice(0, 300);
  if (!note) return void res.status(400).json({ message: "Indica el motivo de la corrección de stock." });
  const allowed = warehouseStockItemIds;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const found = await db.query("SELECT stock,data FROM warehouses WHERE id=$1 FOR UPDATE", [req.params.id]);
    if (!found.rows[0]) throw new Error("El almacén no existe.");
    const stock = isRecord(found.rows[0].stock) ? { ...found.rows[0].stock } : {};
    const now = new Date().toISOString();
    let subtracted = 0;
    for (const itemId of allowed) {
      const quantity = Math.floor(Math.max(0, Number(quantities[itemId]) || 0));
      if (!quantity) continue;
      const current = Math.max(0, Number(stock[itemId]) || 0);
      if (quantity > current)
        throw new Error(`No puedes restar ${quantity} de ${itemId}. Stock disponible: ${current}.`);
      stock[itemId] = current - quantity;
      const movement = {
        id: `ALM-RESTOCK-${randomUUID()}`,
        warehouseId: req.params.id,
        kind: "AJUSTE_RESTA",
        itemId,
        quantity: -quantity,
        actorId: actor.id,
        date: now,
        note,
        reason: "CORRECCION_MANUAL_STOCK",
      };
      await db.query(
        "INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [movement.id, req.params.id, movement.kind, itemId, -quantity, actor.id, now, movement],
      );
      subtracted += quantity;
    }
    if (!subtracted) throw new Error("Ingresa al menos una cantidad mayor a cero para restar.");
    const data = isRecord(found.rows[0].data)
      ? { ...found.rows[0].data, stock, updatedAt: now }
      : { id: req.params.id, stock, updatedAt: now };
    await db.query("UPDATE warehouses SET stock=$2,data=$3,updated_at=now() WHERE id=$1", [req.params.id, stock, data]);
    await db.query("COMMIT");
    res.json({ stock, subtracted });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudo restar el stock." });
  } finally {
    db.release();
  }
});

router.post("/app-storage/warehouses/:id/recharge", async (req, res): Promise<void> => {
  const actor = await authorizedWarehouseActor(req);
  if (!actor) return void res.status(403).json({ message: "Solo Admin o Analista puede cargar stock." });
  const quantities = isRecord(req.body?.quantities) ? req.body.quantities : {};
  const initial = req.body?.initial === true;
  const allowed = warehouseStockItemIds;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const found = await db.query("SELECT stock,data FROM warehouses WHERE id=$1 FOR UPDATE", [req.params.id]);
    if (!found.rows[0]) throw new Error("El almacén no existe.");
    const stock = isRecord(found.rows[0].stock) ? { ...found.rows[0].stock } : {};
    if (initial && Object.values(stock).some((quantity) => Number(quantity) > 0)) throw new Error("El almacén ya tiene stock inicial.");
    const now = new Date().toISOString();
    let added = 0;
    for (const itemId of allowed) {
      const quantity = Math.floor(Math.max(0, Number(quantities[itemId]) || 0));
      if (!quantity) continue;
      stock[itemId] = Math.max(0, Number(stock[itemId]) || 0) + quantity;
      const kind = initial ? "CARGA_INICIAL" : "RECARGA";
      const movement = { id: `ALM-${initial ? "INI" : "REC"}-${randomUUID()}`, warehouseId:req.params.id, kind, itemId, quantity, actorId:actor.id, date:now };
      await db.query("INSERT INTO warehouse_movements(id,warehouse_id,kind,item_id,quantity,actor_id,movement_date,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [movement.id,req.params.id,kind,itemId,quantity,actor.id,now,movement]);
      added += quantity;
    }
    if (!added) throw new Error("Ingresa al menos una cantidad mayor a cero.");
    const data = isRecord(found.rows[0].data) ? { ...found.rows[0].data, stock, updatedAt:now } : { id:req.params.id,stock,updatedAt:now };
    await db.query("UPDATE warehouses SET stock=$2,data=$3,updated_at=now() WHERE id=$1", [req.params.id,stock,data]);
    await db.query("COMMIT");
    res.json({ stock });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudo cargar el stock." });
  } finally { db.release(); }
});

async function validateTradeSale(
  db: QueryClient,
  sale: StoredRecord,
) {
  if (value(sale, "mode") !== "PLANCHAS" || numeric(sale, "planchas") < 80)
    throw new Error("La solicitud debe corresponder a una venta de 80 planchas o más.");

  requireFinalClientForCanje(sale);

  const promoterId = value(sale, "promoterId");
  const marketId = value(sale, "marketId");
  const clientId = value(sale, "clientId");
  if (!promoterId || !marketId || !clientId)
    throw new Error("La solicitud requiere Promotor, Mercado y Cliente.");

  const promoterResult = await db.query(
    "SELECT id,dni,role,status,data FROM users WHERE id=$1 LIMIT 1",
    [promoterId],
  );
  const promoter = promoterResult.rows[0];
  const promoterData = isRecord(promoter?.data) ? promoter.data : {};
  const promoterRole = String(promoter?.role || value(promoterData, "role") || "");
  if (
    !promoter ||
    promoter.status !== "ACTIVO" ||
    !["PROMOTOR", "PROMOTOR ROTATIVO", "PROMOTOR PERMANENTE"].includes(promoterRole)
  )
    throw new Error("El promotor de la solicitud no existe o no está activo.");

  const market = await db.query(
    "SELECT id FROM markets WHERE id=$1 LIMIT 1",
    [marketId],
  );
  if (!market.rows.length)
    throw new Error("El Mercado de la solicitud no existe.");

  const client = await db.query(
    "SELECT id FROM clients WHERE id=$1 AND market_id=$2 LIMIT 1",
    [clientId, marketId],
  );
  if (!client.rows.length)
    throw new Error("El Cliente no pertenece al Mercado.");

  const assignment = await db.query(
    "SELECT market_ids,client_ids FROM assignments WHERE promoter_id=$1 LIMIT 1",
    [promoterId],
  );
  const coverage = assignment.rows[0];
  const allowedMarkets = coverage
    ? Array.isArray(coverage.market_ids) ? coverage.market_ids.map(String) : []
    : value(promoterData, "marketId")
      ? [value(promoterData, "marketId")]
      : [];
  const allowedClients = coverage && Array.isArray(coverage.client_ids)
    ? coverage.client_ids.map(String)
    : [];

  if (!allowedMarkets.includes(marketId))
    throw new Error("El Mercado no está asignado al promotor.");
  if (coverage && !allowedClients.includes(clientId))
    throw new Error("El Cliente no está asignado al promotor.");

  const drafts = saleItemDrafts(sale);
  if (!drafts.length)
    throw new Error("La venta Trade no contiene SKU válidos de Marcas.");
  const skuList = [...new Set(drafts.map((line) => line.sku))];
  const catalog = await db.query(
    "SELECT sku,data FROM product_prices WHERE sku = ANY($1::text[])",
    [skuList],
  );
  const catalogBySku = new Map(
    catalog.rows.map((row) => [
      String(row.sku),
      String(isRecord(row.data) ? row.data.status || "ACTIVO" : "ACTIVO"),
    ]),
  );
  const invalidSku = skuList.find(
    (sku) => !catalogBySku.has(sku) || catalogBySku.get(sku) === "INACTIVO",
  );
  if (invalidSku)
    throw new Error(`SKU no disponible en Marcas: ${invalidSku}.`);

  const saleId = value(sale, "id");
  if (!saleId || !saleId.startsWith("VTA-"))
    throw new Error("Código de venta Trade no válido.");

  return { promoter, promoterData, promoterId, marketId, clientId, saleId };
}

router.get("/app-storage/trade-approvals", async (_req, res): Promise<void> => {
  try {
    const result = await pool.query(
      `WITH pending AS (
         SELECT data,status,requested_at,resolved_at,resolved_by,resolution_comment,created_at
           FROM trade_approvals
          WHERE status='PENDIENTE'
       ),
       recent_resolved AS (
         SELECT data,status,requested_at,resolved_at,resolved_by,resolution_comment,created_at
           FROM trade_approvals
          WHERE status<>'PENDIENTE'
          ORDER BY requested_at DESC,created_at DESC
          LIMIT 200
       )
       SELECT data,status,requested_at,resolved_at,resolved_by,resolution_comment
         FROM (
           SELECT * FROM pending
           UNION ALL
           SELECT * FROM recent_resolved
         ) approvals
        ORDER BY CASE WHEN status='PENDIENTE' THEN 0 ELSE 1 END,
                 requested_at DESC,
                 created_at DESC`,
    );
    res.set("Cache-Control", "private, max-age=15");
    res.json({
      approvals: result.rows.map((row) => ({
        ...(isRecord(row.data) ? row.data : {}),
        status: row.status,
        requestedAt: row.requested_at,
        resolvedAt: row.resolved_at,
        resolvedBy: row.resolved_by,
        resolutionComment: row.resolution_comment,
      })),
    });
  } catch {
    res.status(500).json({ message: "No se pudieron leer las aprobaciones Trade." });
  }
});

router.post("/app-storage/trade-approvals", async (req, res): Promise<void> => {
  const sale = isRecord(req.body?.sale) ? req.body.sale : null;
  if (!sale) {
    res.status(400).json({ message: "Solicitud Trade no válida." });
    return;
  }

  const id = value(req.body as StoredRecord, "id") || `TRD-${randomUUID()}`;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const validated = await validateTradeSale(db as unknown as QueryClient, sale);

    const existingSale = await db.query(
      "SELECT id FROM sales WHERE id=$1 LIMIT 1",
      [validated.saleId],
    );
    if (existingSale.rows.length)
      throw new Error("La venta ya existe y no puede solicitar aprobación nuevamente.");

    const existingApproval = await db.query(
      `SELECT id,status
         FROM trade_approvals
        WHERE id=$1
           OR data->'sale'->>'id'=$2
        LIMIT 1
        FOR UPDATE`,
      [id, validated.saleId],
    );
    if (existingApproval.rows.length)
      throw new Error("Ya existe una solicitud Trade para esta venta.");

    const requestedAt = new Date().toISOString();
    const approval = {
      id,
      promoterId: validated.promoterId,
      promoterName:
        value(validated.promoterData, "name") || value(sale, "promoterName"),
      promoterRole:
        value(validated.promoterData, "role") ||
        String(validated.promoter.role || ""),
      promoterRoleLabel:
        value(validated.promoterData, "roleLabel") ||
        value(validated.promoterData, "role") ||
        String(validated.promoter.role || ""),
      clientId: validated.clientId,
      finalClientName: value(sale, "finalClientName") || undefined,
      marketId: validated.marketId,
      sale: {
        ...sale,
        promoterId: validated.promoterId,
        clientId: validated.clientId,
        marketId: validated.marketId,
        status: "PENDIENTE_APROBACION_TRADE",
      },
      status: "PENDIENTE",
      requestedAt,
    };
    await db.query(
      `INSERT INTO trade_approvals
        (id,promoter_id,client_id,market_id,status,requested_at,data)
       VALUES ($1,$2,$3,$4,'PENDIENTE',$5,$6)`,
      [id, validated.promoterId, validated.clientId, validated.marketId, requestedAt, approval],
    );
    await db.query("COMMIT");
    res.status(201).json({ approval });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to create Trade approval");
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo guardar la solicitud Trade.",
    });
  } finally {
    db.release();
  }
});

router.post("/app-storage/trade-approvals/:id/resolve", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor) {
    res.status(403).json({ message: "Se requiere un usuario Admin o Analista autorizado." });
    return;
  }
  const decision = String(req.body?.decision || "").toUpperCase();
  if (!["APROBADA", "RECHAZADA"].includes(decision)) {
    res.status(400).json({ message: "Decisión no válida." });
    return;
  }
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const found = await db.query("SELECT * FROM trade_approvals WHERE id=$1 FOR UPDATE", [req.params.id]);
    if (!found.rows[0]) throw new Error("La solicitud no existe.");
    if (found.rows[0].status !== "PENDIENTE") throw new Error("La solicitud ya fue resuelta.");
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [`trade-approval:${req.params.id}`],
    );
    await lockInventoryLedger(db as unknown as QueryClient);
    const approvalData = isRecord(found.rows[0].data) ? found.rows[0].data : {};
    const sale = isRecord(approvalData.sale) ? approvalData.sale : null;
    if (!sale) throw new Error("La solicitud no contiene la venta.");
    const resolvedAt = new Date().toISOString();
    if (decision === "APROBADA") {
      const validated = await validateTradeSale(db as unknown as QueryClient, sale);
      const existingSale = await db.query(
        "SELECT id FROM sales WHERE id=$1 LIMIT 1",
        [validated.saleId],
      );
      if (existingSale.rows.length)
        throw new Error("La venta de esta solicitud ya fue registrada.");
      const requirementsToConsume = isRecord(sale.redemptionItems) ? sale.redemptionItems : {};
      const approvedSale = {
        ...sale,
        status: "PENDIENTE",
        tradeApprovalId: String(req.params.id),
        tradeApprovedAt: resolvedAt,
        tradeApprovedBy: actor.id,
        updatedAt: resolvedAt,
      };
      await upsertRecord(db as unknown as QueryClient, "sales", approvedSale);
      const requirements = requirementsToConsume;
      for (const itemId of redemptionItemIds) {
        const quantity = Math.max(0, Number(requirements[itemId]) || 0);
        if (!quantity) continue;
        await upsertRecord(db as unknown as QueryClient, "movements", {
          id: `CAN-${value(approvedSale, "id")}-${itemId}`,
          marketId: value(approvedSale, "marketId"),
          kind: "CANJE",
          itemId,
          quantity,
          actorId: value(approvedSale, "promoterId"),
          actorName: value(approvalData, "promoterName"),
          promoterId: value(approvedSale, "promoterId"),
          date: resolvedAt,
          status: "PENDIENTE",
        });
      }
      await applyWarehouseStockMovement(
        db as unknown as QueryClient,
        value(approvedSale, "marketId"),
        requirements,
        "CANJE",
        String(actor.id),
        `SALE:${value(approvedSale, "id")}`,
      );
    }
    const nextData = {
      ...approvalData,
      status: decision,
      resolvedAt,
      resolvedBy: actor.id,
      resolvedByName: value(actor.data, "name"),
      resolutionComment: String(req.body?.comment || "").trim() || undefined,
    };
    await db.query(
      `UPDATE trade_approvals SET status=$2,resolved_at=$3,resolved_by=$4,resolution_comment=$5,data=$6,updated_at=now() WHERE id=$1`,
      [req.params.id, decision, resolvedAt, actor.id, nextData.resolutionComment || null, nextData],
    );
    await db.query("COMMIT");
    res.json({ approval: nextData, snapshot: decision === "APROBADA" ? await readSnapshot() : undefined });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    res.status(409).json({ message: error instanceof Error ? error.message : "No se pudo resolver la solicitud." });
  } finally {
    db.release();
  }
});

// Catálogos ligeros para habilitar la selección de visita sin esperar ventas y fotos.
router.get("/app-storage/visit-catalog", async (req, res): Promise<void> => {
  try {
    const produceCatalog = async () => {
      const [markets, clients, assignments, revision] = await Promise.all([
        pool.query("SELECT data FROM markets"),
        pool.query("SELECT data FROM clients"),
        pool.query("SELECT data FROM assignments"),
        readCatalogRevision(),
      ]);
      return {
        catalogRevision: revision,
        markets: markets.rows.map((row) => row.data),
        clients: clients.rows.map((row) => row.data),
        assignments: assignments.rows.map((row) => row.data),
      };
    };
    res.setHeader("Cache-Control", "no-store");
    const scope = await dataScopeFor(req);
    if (scope.kind === "full") {
      res.type("application/json").send(await cachedJson("visit-catalog", READ_CACHE_TTL_MS, produceCatalog));
      return;
    }
    const catalog = await cachedValue("visit-catalog", READ_CACHE_TTL_MS, produceCatalog);
    const scoped = scopeSnapshot(scope, {
      markets: catalog.markets as StoredRecord[],
      clients: catalog.clients as StoredRecord[],
      assignments: catalog.assignments as StoredRecord[],
    });
    res.json({
      catalogRevision: catalog.catalogRevision,
      markets: scoped.markets,
      clients: scoped.clients,
      assignments: scoped.assignments,
      dataScope: scopeName(scope),
    });
  } catch (error) {
    req.log.error({ err: error }, "Unable to read visit catalog");
    res.status(500).json({ message: "No se pudieron cargar mercados y clientes." });
  }
});

// Incremental operational feed. The cursor is a database-server timestamp, never a device clock.
// A small overlap protects against timestamp precision and network retries; clients merge by ID.
router.get("/app-storage/operational-changes", async (req, res): Promise<void> => {
  const rawSince = typeof req.query.since === "string" ? req.query.since : "";
  const since = new Date(rawSince);
  if (!rawSince || Number.isNaN(since.getTime())) {
    res.status(400).json({ message: "Cursor de sincronización inválido." });
    return;
  }
  try {
    // Keep a conservative replay window: late commits remain visible even when
    // their updated_at was assigned before the transaction committed.
    // 3 min (antes 10): cada consulta reenviaba todo lo de los últimos 10 min aunque ya se hubiera recibido.
    const replayMs = 3 * 60 * 1000;
    const reconcile = req.query.reconcile === "1";
    const boundary = await pool.query("SELECT clock_timestamp() AS cursor");
    // pg entrega un Date: convertirlo a texto antes perdía los milisegundos y dejaba
    // fuera de esta respuesta lo guardado en el mismo segundo (llegaba en la siguiente).
    const rawCursor = boundary.rows[0].cursor;
    const cursor = (rawCursor instanceof Date ? rawCursor : new Date(String(rawCursor))).toISOString();
    const snapshot: Partial<StorageSnapshot> = {};
    for (const name of ["sales", "attendance", "movements"] as const) {
      const { table } = collectionConfig[name];
      const result = await pool.query(
        reconcile
          ? `SELECT data,status FROM ${table} ORDER BY updated_at ASC`
          : `SELECT data,status FROM ${table} WHERE updated_at >= $1::timestamptz AND updated_at <= $2::timestamptz ORDER BY updated_at ASC`,
        reconcile ? [] : [new Date(since.getTime() - replayMs).toISOString(), cursor],
      );
      snapshot[name] = result.rows.map((row) => ({
        ...(row.data as StoredRecord),
        status: String(row.status || (row.data as StoredRecord).status || "SINCRONIZADA"),
      }));
    }
    const removed = await pool.query(
      reconcile
        ? "SELECT collection,record_id FROM app_storage_tombstones WHERE collection = ANY($1::text[])"
        : "SELECT collection,record_id FROM app_storage_tombstones WHERE collection = ANY($1::text[]) AND deleted_at >= $2::timestamptz",
      reconcile
        ? [["sales", "attendance", "movements"]]
        : [["sales", "attendance", "movements"], new Date(since.getTime() - replayMs).toISOString()],
    );
    const deleted = { sales: [] as string[], attendance: [] as string[], movements: [] as string[] };
    for (const row of removed.rows) {
      const collection = String(row.collection) as keyof typeof deleted;
      if (collection in deleted) deleted[collection].push(String(row.record_id));
    }
    res.setHeader("Cache-Control", "no-store");
    const scope = await dataScopeFor(req);
    res.json({ cursor, snapshot: scopeSnapshot(scope, snapshot), deleted, dataScope: scopeName(scope) });
  } catch (error) {
    req.log.error({ err: error }, "Unable to read incremental operational changes");
    res.status(500).json({ message: "No se pudieron consultar los cambios operativos." });
  }
});

// Completa la URL de una foto subida después de que el registro ya se sincronizó
// (fotos que quedaron en la cola del celular). Solo escribe esa foto y solo si el
// registro aún no tiene una: nunca reemplaza otra foto ni pisa ediciones del
// registro hechas por un administrador. Un registro eliminado no existe y no se crea.
const photoTargets: Record<string, Record<string, string>> = {
  sale: { receiptPhoto: "receipt_photo", exchangePhoto: "exchange_photo" },
  attendance: { photo: "photo" },
};
const evidencePhotoUrl =
  /^(https?:\/\/[^/\s]+)?\/api\/evidence-photos\/(storage|drive)\/[A-Za-z0-9_-]+$/;

router.post("/app-storage/records/photo", async (req, res): Promise<void> => {
  const entityType = String(req.body?.entityType || "");
  const field = String(req.body?.field || "");
  const entityId = String(req.body?.entityId || "").trim();
  const url = String(req.body?.url || "").trim();
  const column = photoTargets[entityType]?.[field];
  if (!column || !entityId || !evidencePhotoUrl.test(url)) {
    res.status(400).json({ message: "Datos de fotografía inválidos." });
    return;
  }
  const table = entityType === "sale" ? "sales" : "attendance";
  try {
    const updated = await pool.query(
      `UPDATE ${table}
          SET ${column}=$2,
              data=jsonb_set(COALESCE(data,'{}'::jsonb),$3::text[],to_jsonb($2::text),true),
              updated_at=now()
        WHERE id=$1 AND COALESCE(${column},'')=''
        RETURNING id`,
      [entityId, url, [field]],
    );
    if (updated.rows.length) {
      bumpDataVersion();
      res.json({ status: "saved" });
      return;
    }
    const current = await pool.query(
      `SELECT ${column} AS photo FROM ${table} WHERE id=$1 LIMIT 1`,
      [entityId],
    );
    if (!current.rows.length) {
      res.status(404).json({ status: "missing", message: "El registro aún no existe en PostgreSQL." });
      return;
    }
    res.json({ status: current.rows[0].photo === url ? "unchanged" : "kept-existing" });
  } catch (error) {
    req.log.error({ err: error }, "Unable to attach evidence photo");
    res.status(500).json({ message: "No se pudo guardar la fotografía en el registro." });
  }
});

// Verificación del botón "Sincronizar": el celular envía los IDs que tiene como
// sincronizados y el servidor responde cuáles no existen. Reemplaza descargar
// la base completa solo para comparar IDs. Respeta los registros eliminados.
router.post("/app-storage/verify-ids", async (req, res): Promise<void> => {
  const toIds = (input: unknown) =>
    Array.isArray(input)
      ? [...new Set(input.map((id) => String(id || "").trim()).filter(Boolean))].slice(0, 50_000)
      : [];
  const salesIds = toIds(req.body?.sales);
  const attendanceIds = toIds(req.body?.attendance);
  try {
    const [sales, attendance] = await Promise.all([
      salesIds.length
        ? pool.query("SELECT id FROM sales WHERE id = ANY($1::text[])", [salesIds])
        : { rows: [] as Array<Record<string, unknown>> },
      attendanceIds.length
        ? pool.query("SELECT id FROM attendance WHERE id = ANY($1::text[])", [attendanceIds])
        : { rows: [] as Array<Record<string, unknown>> },
    ]);
    const foundSales = new Set(sales.rows.map((row) => String(row.id)));
    const foundAttendance = new Set(attendance.rows.map((row) => String(row.id)));
    res.setHeader("Cache-Control", "no-store");
    res.json({
      missing: {
        sales: salesIds.filter((id) => !foundSales.has(id)),
        attendance: attendanceIds.filter((id) => !foundAttendance.has(id)),
      },
      checked: { sales: salesIds.length, attendance: attendanceIds.length },
    });
  } catch (error) {
    req.log.error({ err: error }, "Unable to verify synchronized ids");
    res.status(500).json({ message: "No se pudo verificar el historial en PostgreSQL." });
  }
});

router.get("/app-storage", async (req, res): Promise<void> => {
  try {
    // El cursor se calcula en cada pedido; el snapshot y la revisión se toman
    // de la caché (una sola lectura completa aunque muchos abran la app a la vez).
    const syncCursor = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const produceSnapshot = async () => ({
      catalogRevision: await readCatalogRevision(),
      snapshot: await readSnapshot(),
    });
    const scope = await dataScopeFor(req);
    if (scope.kind === "full") {
      const cached = await cachedJson("full-snapshot", READ_CACHE_TTL_MS, produceSnapshot);
      res
        .type("application/json")
        .send(
          `{"storage":"digitalocean-postgresql","stockSource":"warehouses","syncCursor":${JSON.stringify(syncCursor)},${cached.slice(1)}`,
        );
      return;
    }
    // Rol con alcance limitado: misma lectura en caché, filtrada a lo que le corresponde.
    const full = await cachedValue("full-snapshot", READ_CACHE_TTL_MS, produceSnapshot);
    res.json({
      storage: "digitalocean-postgresql",
      stockSource: "warehouses",
      syncCursor,
      dataScope: scopeName(scope),
      catalogRevision: full.catalogRevision,
      snapshot: scopeSnapshot(scope, full.snapshot),
    });
  } catch (error) {
    req.log.error({ err: error }, "Unable to read app storage");
    res.status(500).json({ message: "No se pudo leer PostgreSQL." });
  }
});

router.post("/app-storage/sync", async (req, res): Promise<void> => {
  try {
    const incoming = req.body?.snapshot;
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
      res.status(400).json({ message: "El snapshot es obligatorio." });
      return;
    }
    const incomingRevision =
      typeof req.body?.catalogRevision === "string"
        ? req.body.catalogRevision
        : null;
    const scope = await dataScopeFor(req);
    const denied = writeScopeError(scope, incoming as Partial<StorageSnapshot>);
    if (denied) {
      res.status(403).json({ code: "WRITE_NOT_ALLOWED", message: denied });
      return;
    }
    const snapshot = await withSyncSlot(() => syncSnapshot(
      incoming as Partial<StorageSnapshot>,
      incomingRevision,
      req.body?.compactAttendance === true && Array.isArray(incoming.attendance) && incoming.attendance.length === 1 && Object.keys(incoming).every((key) => key === "attendance"),
      req.body?.compactSale === true && Array.isArray(incoming.sales) && incoming.sales.length === 1 && Object.keys(incoming).every((key) => key === "sales"),
    ));
    res.json({
      storage: "digitalocean-postgresql",
      syncedAt: new Date().toISOString(),
      catalogRevision: await readCatalogRevision(),
      snapshot: scopeSnapshot(scope, snapshot),
    });
  } catch (error) {
    if (error instanceof SyncRejectedError) {
      req.log.warn({ err: error }, "Sync rejected by business rule");
      res.status(409).json({ code: error.code, message: error.message });
      return;
    }
    req.log.error({ err: error }, "Unable to sync app storage");
    res.status(500).json({
      message:
        error instanceof Error
          ? error.message
          : "No se pudo sincronizar PostgreSQL.",
    });
  }
});

// Historial privado del promotor: credenciales verificadas contra PostgreSQL.
router.get("/app-storage/promoter/attendance", async (req, res): Promise<void> => {
  const promoterRoles = ["PROMOTOR", "PROMOTOR PERMANENTE", "PROMOTOR ROTATIVO"];
  // Con pase válido de promotor no hace falta la clave; si no, DNI y clave
  // (versiones anteriores de la app).
  const session = sessionOf(req);
  const sessionPromoterId =
    session && promoterRoles.includes(session.role.toUpperCase()) ? session.id : "";
  const dni = String(req.get("x-promoter-dni") || "").trim();
  const password = String(req.get("x-promoter-key") || "");
  if (!sessionPromoterId && (!/^\d{8}$/.test(dni) || !password)) {
    res.status(401).json({ message: "Sesión no válida." });
    return;
  }
  try {
    let promoterId = sessionPromoterId;
    if (!promoterId) {
      const credentials = await pool.query(
        "SELECT id,role,password_hash,status FROM users WHERE dni=$1 LIMIT 1",
        [dni],
      );
      const actor = credentials.rows[0];
      if (!actor || actor.status !== "ACTIVO" ||
          !promoterRoles.includes(String(actor.role || "").toUpperCase()) ||
          !actor.password_hash || !(await passwordMatchesStored(password, String(actor.password_hash)))) {
        res.status(403).json({ message: "No autorizado." });
        return;
      }
      promoterId = String(actor.id);
    }
    const body = await cachedJson(`promoter-attendance:${promoterId}`, READ_CACHE_TTL_MS, async () => {
      const rows = await pool.query(
        "SELECT data,status FROM attendance WHERE promoter_id=$1 ORDER BY event_date DESC",
        [promoterId],
      );
      return { attendance: rows.rows.map((row) => ({
        ...(row.data as StoredRecord),
        status: String(row.status || "SINCRONIZADA"),
      })) };
    });
    res.setHeader("Cache-Control", "no-store");
    res.type("application/json").send(body);
  } catch (error) {
    req.log.error({ err: error }, "Unable to refresh promoter attendance");
    res.status(500).json({ message: "No se pudo actualizar la asistencia." });
  }
});

router.get("/app-storage/assignments", async (req, res): Promise<void> => {
  try {
    const produceAssignments = async () => {
      const result = await pool.query("SELECT data FROM assignments");
      return { storage: "digitalocean-postgresql", assignments: result.rows.map((row) => row.data) };
    };
    const scope = await dataScopeFor(req);
    if (scope.kind === "full") {
      res.type("application/json").send(await cachedJson("assignments", READ_CACHE_TTL_MS, produceAssignments));
      return;
    }
    const all = await cachedValue("assignments", READ_CACHE_TTL_MS, produceAssignments);
    res.json({
      storage: all.storage,
      assignments: scopeSnapshot(scope, { assignments: all.assignments as StoredRecord[] }).assignments,
    });
  } catch (error) {
    req.log.error({ err: error }, "Unable to read assignments");
    res.status(500).json({ message: "No se pudieron leer las asignaciones." });
  }
});

router.post("/app-storage/assignments", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor) {
    res.status(403).json({
      message: "Solo Admin o Analista puede modificar asignaciones.",
    });
    return;
  }
  const assignment = isRecord(req.body?.assignment) ? req.body.assignment : {};
  const promoterId = value(assignment, "promoterId");
  const marketIds = Array.isArray(assignment.marketIds)
    ? [...new Set(assignment.marketIds.map((item: unknown) => String(item).trim()).filter(Boolean))]
    : [];
  const clientIds = Array.isArray(assignment.clientIds)
    ? [...new Set(assignment.clientIds.map((item: unknown) => String(item).trim()).filter(Boolean))]
    : [];
  if (!promoterId) {
    res.status(400).json({ message: "La asignación requiere promoterId." });
    return;
  }

  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const promoterResult = await db.query(
      "SELECT id,dni,role,status,data FROM users WHERE id=$1 FOR UPDATE",
      [promoterId],
    );
    const promoter = promoterResult.rows[0];
    const role = String(promoter?.role || promoter?.data?.role || "");
    if (
      !promoter ||
      promoter.status !== "ACTIVO" ||
      !["PROMOTOR", "PROMOTOR ROTATIVO", "PROMOTOR PERMANENTE", "COORDINADOR"].includes(role)
    )
      throw new Error("Selecciona un Promotor o Coordinador activo.");

    const previous = await db.query("SELECT market_ids,client_ids FROM assignments WHERE promoter_id=$1", [promoterId]);
    const oldMarkets = previous.rows[0]?.market_ids || [];
    const oldClients = previous.rows[0]?.client_ids || [];
    if (marketIds.length) {
      const marketResult = await db.query(
        "SELECT id FROM markets WHERE id = ANY($1::text[]) AND (status='ACTIVO' OR id=ANY($2::text[]))",
        [marketIds, oldMarkets],
      );
      if (marketResult.rows.length !== marketIds.length)
        throw new Error("Una o más asignaciones apuntan a Mercados inactivos o inexistentes.");
    }
    if (!marketIds.length && clientIds.length)
      throw new Error("No puedes asignar Clientes sin asignar al menos un Mercado.");

    if (clientIds.length) {
      const clientResult = await db.query(
        "SELECT id,market_id FROM clients WHERE id = ANY($1::text[]) AND (status='ACTIVO' OR id=ANY($2::text[]))",
        [clientIds, oldClients],
      );
      if (clientResult.rows.length !== clientIds.length)
        throw new Error("Uno o más Clientes están inactivos o no existen.");
      const invalidClient = clientResult.rows.find(
        (row) => !marketIds.includes(String(row.market_id)),
      );
      if (invalidClient)
        throw new Error("Todos los Clientes asignados deben pertenecer a los Mercados seleccionados.");
    }

    const updatedAt = new Date().toISOString();
    const normalized = {
      promoterId,
      promoterDni: String(promoter.dni || ""),
      marketIds,
      clientIds,
      updatedAt,
    };
    await db.query(
      `INSERT INTO assignments
        (promoter_id,promoter_dni,market_ids,client_ids,data,record_updated_at)
       VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(promoter_id) DO UPDATE SET
         promoter_dni=EXCLUDED.promoter_dni,
         market_ids=EXCLUDED.market_ids,
         client_ids=EXCLUDED.client_ids,
         data=EXCLUDED.data,
         record_updated_at=EXCLUDED.record_updated_at,
         updated_at=now()`,
      [promoterId, normalized.promoterDni, marketIds, clientIds, normalized, updatedAt],
    );

    const currentData = isRecord(promoter.data) ? promoter.data : {};
    const nextUserData = { ...currentData, updatedAt };
    if (marketIds.length) nextUserData.marketId = marketIds[0];
    else delete nextUserData.marketId;
    await db.query(
      "UPDATE users SET data=$2,record_updated_at=$3,updated_at=now() WHERE id=$1",
      [promoterId, nextUserData, updatedAt],
    );

    await db.query("COMMIT");
    // El COMMIT es la confirmación. No bloquear la respuesta con readSnapshot().
    res.json({
      storage: "digitalocean-postgresql",
      assignment: normalized,
    });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to save assignment");
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo guardar la asignación.",
    });
  } finally {
    db.release();
  }
});

router.post(
  "/app-storage/admin/users/sync",
  async (req, res): Promise<void> => {
    const actor = await authorizedTradeActor(req);
    if (!actor) {
      res.status(403).json({
        message: "Solo Admin o Analista pueden importar o sincronizar usuarios.",
      });
      return;
    }
    const users = req.body?.users;
    if (
      !Array.isArray(users) ||
      !users.length ||
      users.some(
        (user) => !isRecord(user) || !/^\d{8}$/.test(value(user, "dni")),
      )
    ) {
      res.status(400).json({
        message: "El archivo debe contener usuarios válidos con DNI de 8 dígitos.",
      });
      return;
    }
    const dnis = users.map((user) => value(user, "dni"));
    if (new Set(dnis).size !== dnis.length) {
      res.status(400).json({
        message:
          "El archivo contiene DNI repetidos. No se actualizó ningún usuario.",
      });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const revisionIsCurrent = await lockAndValidateCatalogRevision(
        client as unknown as QueryClient,
        req.get("x-catalog-revision") || null,
      );
      if (!revisionIsCurrent) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message: "La información cambió. Vuelve a cargar el archivo.",
        });
        return;
      }
      for (const user of users) {
        await upsertRecord(client as unknown as QueryClient, "users", {
          ...user,
          catalogArchived: false,
        });
      }
      const archivedAt = new Date().toISOString();
      await client.query(
        `UPDATE users
       SET status='INACTIVO',
           data=(data - 'sheetArchived' - 'sheetArchivedAt') ||
                jsonb_build_object('status','INACTIVO','catalogArchived',true,'catalogArchivedAt',$2::text),
           record_updated_at=$2,
           updated_at=now()
       WHERE NOT (dni = ANY($1::text[]))`,
        [dnis, archivedAt],
      );
      await client.query("COMMIT");
      res.json({ synced: dnis.length, snapshot: await readSnapshot() });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      req.log.error(
        { err: error },
        "Unable to synchronize authoritative users",
      );
      res
        .status(500)
        .json({ message: "No se pudo sincronizar el archivo de Promotores." });
    } finally {
      client.release();
    }
  },
);

// Administrative record corrections keep stable IDs. Legacy movement edits never mutate operational stock.
router.all(
  "/app-storage/admin/records/:collection/:id",
  async (req, res): Promise<void> => {
    const name = String(req.params.collection) as CollectionName;
    const id = String(req.params.id);
    if (
      !["markets", "users", "attendance", "movements"].includes(name) ||
      !["PUT", "DELETE"].includes(req.method)
    ) {
      res.status(400).json({ message: "Operación no válida." });
      return;
    }
    const actor = await authorizedTradeActor(req);
    if (!actor) {
      res.status(403).json({
        message: "Solo Admin o Analista pueden editar o eliminar registros.",
      });
      return;
    }
    if (
      name === "users" &&
      id === actor.id &&
      (req.method === "DELETE" || req.body?.record?.status === "INACTIVO")
    ) {
      res
        .status(409)
        .json({ message: "No puedes eliminar o desactivar tu propia sesión." });
      return;
    }
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await lockInventoryLedger(db as unknown as QueryClient);
      const table = collectionConfig[name].table;
      const result = await db.query(
        `SELECT data FROM ${table} WHERE id=$1 FOR UPDATE`,
        [id],
      );
      if (!result.rows[0])
        throw new Error("El registro ya no existe. Actualiza la pantalla.");
      const old = result.rows[0].data as StoredRecord;
      const input = isRecord(req.body?.record) ? req.body.record : {};
      const deleting = req.method === "DELETE";
      const fields: Record<string, string[]> = {
        markets: [
          "name",
          "region",
          "department",
          "province",
          "district",
          "warehouseId",
          "status",
        ],
        users: [
          "dni",
          "name",
          "role",
          "roleLabel",
          "marketId",
          "clientId",
          "status",
          "password",
        ],
        attendance: [
          "promoterId",
          "clientId",
          "marketId",
          "type",
          "date",
          "photo",
        ],
        movements: [
          "promoterId",
          "actorId",
          "actorName",
          "marketId",
          "quantity",
          "date",
          "itemId",
          "canjeProductId",
          "canjeProductLabel",
          "canjeComponents",
          "degustacionProductId",
          "degustacionProductLabel",
        ],
      };
      const next: StoredRecord = {
        ...old,
        ...Object.fromEntries(
          fields[name]
            .filter((key) => key in input)
            .map((key) => [key, input[key]]),
        ),
        id,
        updatedAt: new Date().toISOString(),
      };
      const required = (keys: string[]) => {
        if (keys.some((key) => !value(next, key).trim()))
          throw new Error("Completa todos los campos obligatorios.");
      };
      if (!deleting) {
        if (name === "markets") {
          required(["name", "department", "province", "district"]);
          if (value(next, "warehouseId")) {
            const warehouse = await db.query(
              "SELECT id FROM warehouses WHERE id=$1 AND (status='ACTIVO' OR id=$2) LIMIT 1",
              [next.warehouseId, value(old, "warehouseId")],
            );
            if (!warehouse.rows.length)
              throw new Error("El almacén seleccionado no existe o está inactivo.");
          }
        }
        if (name === "users") {
          const nextRole = value(next, "role");
          if (
            ![
              "PROMOTOR",
              "PROMOTOR ROTATIVO",
              "PROMOTOR PERMANENTE",
              "COORDINADOR",
              "SUPERVISOR",
              "ANALISTA",
              "TRADE",
              "ADMIN",
              "CLIENTE",
            ].includes(nextRole)
          )
            throw new Error("Rol no válido.");
          required(["name", "role", "status"]);
          if (!/^\d{8}$/.test(value(next, "dni")))
            throw new Error("El DNI debe tener 8 dígitos.");
          const duplicateDni = await db.query(
            "SELECT id FROM users WHERE dni=$1 AND id<>$2 LIMIT 1",
            [next.dni, id],
          );
          if (duplicateDni.rows.length)
            throw new Error("Ya existe otro usuario con este DNI.");
          if (value(input, "password") && value(input, "password").length < 3)
            throw new Error("La clave debe tener al menos 3 caracteres.");
          if (!value(input, "password")) delete next.password;

          const needsMarket = [
            "PROMOTOR",
            "PROMOTOR ROTATIVO",
            "PROMOTOR PERMANENTE",
            "COORDINADOR",
          ].includes(nextRole);
          if (needsMarket) {
            required(["marketId"]);
            const marketExists = await db.query(
              "SELECT id FROM markets WHERE id=$1 LIMIT 1",
              [next.marketId],
            );
            if (!marketExists.rows.length)
              throw new Error("Selecciona un Mercado activo para este usuario.");
            delete next.clientId;
          } else if (nextRole === "CLIENTE") {
            required(["clientId"]);
            const clientExists = await db.query(
              "SELECT id FROM clients WHERE id=$1 LIMIT 1",
              [next.clientId],
            );
            if (!clientExists.rows.length)
              throw new Error("Selecciona un Cliente activo para esta cuenta.");
            delete next.marketId;
          } else {
            delete next.clientId;
            delete next.marketId;
          }
        }
        if (name === "attendance" || name === "movements") {
          if (!Number.isFinite(new Date(value(next, "date")).getTime()))
            throw new Error("Fecha no válida.");
          required(["marketId"]);
          if (
            !(
              await db.query("SELECT id FROM markets WHERE id=$1", [
                next.marketId,
              ])
            ).rows.length
          )
            throw new Error("El mercado no existe.");
        }
        if (name === "attendance") {
          required(["promoterId", "clientId", "photo"]);
          if (!["ENTRADA", "SALIDA"].includes(value(next, "type")))
            throw new Error("Evento no válido.");
          if (
            !(
              await db.query(
                "SELECT id FROM clients WHERE id=$1 AND market_id=$2",
                [next.clientId, next.marketId],
              )
            ).rows.length
          )
            throw new Error("El cliente no pertenece al mercado.");
          const promoter = await db.query(
            "SELECT data FROM users WHERE id=$1",
            [next.promoterId],
          );
          if (!promoter.rows.length) throw new Error("El promotor no existe.");
          next.promoterRole = promoter.rows[0].data.role;
          next.promoterRoleLabel =
            promoter.rows[0].data.roleLabel || next.promoterRole;
        }
      }
      if (
        name === "users" &&
        (deleting || next.role !== old.role || next.status === "INACTIVO")
      ) {
        if (["ADMIN", "ANALISTA"].includes(value(old, "role"))) {
          const others = await db.query(
            "SELECT id FROM users WHERE id<>$1 AND data->>'role' IN ('ADMIN','ANALISTA')",
            [id],
          );
          if (!others.rows.length)
            throw new Error(
              "Debes conservar al menos un administrador o analista activo.",
            );
        }
      }
      if (name === "users" && deleting) {
        const relatedChecks = [
          ["sales", "promoter_id"],
          ["attendance", "promoter_id"],
          ["inventory_movements", "actor_id"],
          ["trade_approvals", "promoter_id"],
          ["warehouse_movements", "actor_id"],
        ] as const;
        for (const [relatedTable, relatedColumn] of relatedChecks) {
          const related = await db.query(
            `SELECT 1 FROM ${relatedTable} WHERE ${relatedColumn}=$1 LIMIT 1`,
            [id],
          );
          if (related.rows.length)
            throw new Error(
              "El usuario tiene historial operativo. Cámbialo a INACTIVO en lugar de eliminarlo.",
            );
        }
      }
      if (name === "markets" && deleting) {
        for (const related of [
          "clients",
          "sales",
          "attendance",
          "inventory_movements",
        ]) {
          if (
            (
              await db.query(
                `SELECT 1 FROM ${related} WHERE market_id=$1 LIMIT 1`,
                [id],
              )
            ).rows.length
          )
            throw new Error(
              "El mercado tiene registros relacionados. Reasígnalos antes de eliminarlo.",
            );
        }
      }
      if (name === "attendance") {
        const originalType = value(old, "type");
        const originalPromoterId = value(old, "promoterId");
        const originalMarketId = value(old, "marketId");
        const originalDate = value(old, "date");
        if (originalType === "SALIDA" && originalPromoterId && originalMarketId && originalDate) {
          const closureId = `CLOSE-${id}`;
          const closure = await db.query(
            "SELECT id,tasting_used,data FROM session_closures WHERE id=$1 FOR UPDATE",
            [closureId],
          );
          const linkedClosure = closure.rows[0];
          if (linkedClosure && !deleting) {
            const relationshipChanged =
              value(next, "promoterId") !== originalPromoterId ||
              value(next, "marketId") !== originalMarketId ||
              value(next, "clientId") !== value(old, "clientId") ||
              value(next, "type") !== originalType ||
              value(next, "date") !== originalDate;
            if (relationshipChanged)
              throw new Error("Esta Salida tiene un cierre asociado. Solo puedes reemplazar la evidencia.");
          }
          if (deleting) {
            // Las salidas anteriores sin ID de cierre determinístico se protegen:
            // no se puede atribuir con seguridad el consumo de otra jornada.
            if (!linkedClosure) {
              const orphanMovements = await db.query(
                "SELECT 1 FROM inventory_movements WHERE id = ANY($1::text[]) LIMIT 1",
                [[`DEG-${id}-900G`, `DEG-${id}-85G`]],
              );
              if (orphanMovements.rows.length)
                throw new Error("La salida tiene degustaciones sin cierre asociado. Regulariza antes de eliminar.");
              const legacy = await db.query(
                `SELECT 1 FROM session_closures
                  WHERE promoter_id=$1 AND market_id=$2
                    AND ABS(EXTRACT(EPOCH FROM (closure_date - $3::timestamptz))) <= 43200
                  LIMIT 1`,
                [originalPromoterId, originalMarketId, originalDate],
              );
              if (legacy.rows.length)
                throw new Error("Esta salida tiene un cierre histórico sin vínculo exacto. Requiere regularización manual para proteger el stock.");
            } else {
              const linkedMovements = await db.query(
                `SELECT id FROM inventory_movements
                  WHERE id = ANY($1::text[]) AND kind='DEGUSTACION'
                  FOR UPDATE`,
                [[`DEG-${id}-900G`, `DEG-${id}-85G`]],
              );
              const movements = linkedMovements.rows.map((row) => String(row.id));
              for (const movementId of movements) {
                await restoreWarehouseStockMovements(
                  db as unknown as QueryClient,
                  `DEGUSTACION:${movementId}`,
                  actor.id,
                );
                await db.query("DELETE FROM inventory_movements WHERE id=$1", [movementId]);
                await db.query(
                  `INSERT INTO app_storage_tombstones(collection,record_id,deleted_at)
                   VALUES('movements',$1,now())
                   ON CONFLICT(collection,record_id) DO UPDATE SET deleted_at=now()`,
                  [movementId],
                );
              }
              if (Number(linkedClosure.tasting_used) > 0 && movements.length === 0)
                throw new Error("La salida tiene consumo sin movimientos identificables. Regulariza antes de eliminar.");
              await db.query("DELETE FROM session_closures WHERE id=$1", [closureId]);
              await db.query(
                `INSERT INTO app_storage_tombstones(collection,record_id,deleted_at)
                 VALUES('closures',$1,now())
                 ON CONFLICT(collection,record_id) DO UPDATE SET deleted_at=now()`,
                [closureId],
              );
            }
          }
        }
      }
      if (name === "movements") {
        if (!deleting && !String(next.kind).includes("DEGUSTACION")) {
          if (!value(next, "itemId") && !isRecord(next.canjeComponents))
            throw new Error("Selecciona un producto de canje.");
          if (
            isRecord(next.canjeComponents) &&
            Object.entries(next.canjeComponents).some(
              ([key, qty]) =>
                !redemptionItemIds.includes(key) ||
                !Number.isInteger(qty) ||
                Number(qty) < 0,
            )
          )
            throw new Error("Composición de canje inválida.");
        }
        if (
          !deleting &&
          (!Number.isInteger(Number(next.quantity)) ||
            Number(next.quantity) <= 0)
        )
          throw new Error("La cantidad debe ser un entero mayor que cero.");
        const saleId = saleIdFromCanjeMovement(old);
        if (saleId)
          throw new Error(
            "Este canje está asociado a una venta. Edítalo desde Ventas para mantener evidencias y stock de Almacén.",
          );
        // inventory_movements es histórico/eventos. El saldo operativo no se
        // recalcula aquí: cualquier consumo/restauración real ocurre en
        // warehouse_movements mediante la venta o cierre de sesión.
      }
      if (deleting) {
        await db.query(`DELETE FROM ${table} WHERE id=$1`, [id]);
        await db.query(
          "INSERT INTO app_storage_tombstones (collection,record_id,deleted_at) VALUES ($1,$2,now()) ON CONFLICT (collection,record_id) DO UPDATE SET deleted_at=now()",
          [name, id],
        );
        if (name === "users")
          await db.query("DELETE FROM assignments WHERE promoter_id=$1", [id]);
      } else if (name === "users") {
        // Solo se recalcula si la clave cambió: rehacer el hash con la misma clave
        // anulaba los pases de sesión de esa persona.
        const currentHash = await db.query("SELECT password_hash FROM users WHERE id=$1", [id]);
        const storedHash = String(currentHash.rows[0]?.password_hash || "");
        const passwordHash =
          value(next, "password") && !(await passwordMatchesStored(value(next, "password"), storedHash))
            ? await hashPassword(value(next, "password"))
            : null;
        delete next.password;
        await db.query(
          "UPDATE users SET dni=$2,name=$3,role=$4,status=$5,password_hash=COALESCE($6,password_hash),data=$7,record_updated_at=$8,updated_at=now() WHERE id=$1",
          [
            id,
            next.dni,
            next.name,
            next.role,
            next.status,
            passwordHash,
            next,
            next.updatedAt,
          ],
        );
        if (
          ["PROMOTOR", "PROMOTOR ROTATIVO", "PROMOTOR PERMANENTE", "COORDINADOR"].includes(
            value(next, "role"),
          )
        ) {
          await db.query(
            "UPDATE assignments SET promoter_dni=$2,updated_at=now() WHERE promoter_id=$1",
            [id, next.dni],
          );
        } else {
          await db.query("DELETE FROM assignments WHERE promoter_id=$1", [id]);
        }
      } else if (name === "attendance") {
        await db.query(
          "UPDATE attendance SET promoter_id=$2,client_id=$3,market_id=$4,event_type=$5,event_date=$6,photo=$7,data=$8,record_updated_at=$9,updated_at=now() WHERE id=$1",
          [
            id,
            next.promoterId,
            next.clientId,
            next.marketId,
            next.type,
            next.date,
            next.photo,
            next,
            next.updatedAt,
          ],
        );
      } else if (name === "movements") {
        await db.query(
          "UPDATE inventory_movements SET market_id=$2,item_id=$3,quantity=$4,actor_id=$5,movement_date=$6,data=$7,record_updated_at=$8,updated_at=now() WHERE id=$1",
          [
            id,
            next.marketId,
            next.itemId || null,
            next.quantity,
            next.actorId,
            next.date,
            next,
            next.updatedAt,
          ],
        );
      } else await upsertRecord(db as unknown as QueryClient, name, next);
      await db.query("COMMIT");
      res.json({ snapshot: await readSnapshot() });
    } catch (error) {
      await db.query("ROLLBACK");
      req.log.error({ err: error }, "Administrative correction failed");
      res.status(409).json({
        message:
          error instanceof Error && !("code" in error)
            ? error.message
            : "No se pudo guardar. Verifica duplicados y registros relacionados.",
      });
    } finally {
      db.release();
    }
  },
);

router.post("/app-storage/admin/markets", async (req, res): Promise<void> => {
  if (!(await authorizedCatalogActor(req))) {
    res.status(403).json({ message: "Solo Analista y Admin pueden crear mercados." });
    return;
  }
  const input = req.body?.market;
  if (
    !isRecord(input) ||
    !value(input, "name") ||
    !value(input, "department") ||
    !value(input, "province") ||
    !value(input, "district")
  ) {
    res.status(400).json({
      message:
        "El mercado requiere nombre, departamento, provincia y distrito.",
    });
    return;
  }
  const market: StoredRecord = {
    id: value(input, "id") || `MKT-${randomUUID()}`,
    name: value(input, "name").toUpperCase(),
    region:
      value(input, "region").toUpperCase() ||
      value(input, "department").toUpperCase(),
    department: value(input, "department").toUpperCase(),
    province: value(input, "province").toUpperCase(),
    district: value(input, "district").toUpperCase(),
    warehouseId: value(input, "warehouseId") || undefined,
    status: "ACTIVO",
    updatedAt: new Date().toISOString(),
  };
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [`market-name:${market.name}`],
    );
    const duplicate = await db.query(
      "SELECT id FROM markets WHERE UPPER(name)=UPPER($1) AND id<>$2 LIMIT 1",
      [market.name, market.id],
    );
    if (duplicate.rows.length)
      throw new Error("Ya existe otro mercado con ese nombre.");

    if (value(market, "warehouseId")) {
      const warehouse = await db.query(
        "SELECT id FROM warehouses WHERE id=$1 LIMIT 1",
        [market.warehouseId],
      );
      if (!warehouse.rows.length)
        throw new Error("El almacén seleccionado no existe o está inactivo.");
    }
    await upsertRecord(db as unknown as QueryClient, "markets", market);
    await db.query("COMMIT");
    res.status(201).json({ market });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to create market");
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo crear el mercado.",
    });
  } finally {
    db.release();
  }
});

router.post("/app-storage/admin/users", async (req, res): Promise<void> => {
  if (!(await authorizedCatalogActor(req))) {
    res.status(403).json({
      message: "Solo Analista y Admin pueden crear usuarios.",
    });
    return;
  }
  const input = req.body?.user;
  const dni = isRecord(input) ? value(input, "dni") : "";
  const name = isRecord(input) ? value(input, "name") : "";
  const role = isRecord(input) ? value(input, "role") : "";
  const password = isRecord(input) ? value(input, "password") : "";
  const validRoles = new Set([
    "PROMOTOR",
    "PROMOTOR ROTATIVO",
    "PROMOTOR PERMANENTE",
    "COORDINADOR",
    "SUPERVISOR",
    "ANALISTA",
    "TRADE",
    "ADMIN",
    "CLIENTE",
  ]);
  if (
    !isRecord(input) ||
    !/^\d{8}$/.test(dni) ||
    !name ||
    !validRoles.has(role) ||
    password.length < 3
  ) {
    res.status(400).json({
      message:
        "Completa DNI de 8 dígitos, nombre, rol y una clave de al menos 3 caracteres.",
    });
    return;
  }
  const needsMarket = [
    "PROMOTOR",
    "PROMOTOR ROTATIVO",
    "PROMOTOR PERMANENTE",
    "COORDINADOR",
  ].includes(role);
  if (needsMarket && !value(input, "marketId")) {
    res.status(400).json({ message: "Selecciona un Mercado activo para este usuario." });
    return;
  }
  if (role === "CLIENTE" && !value(input, "clientId")) {
    res.status(400).json({ message: "Selecciona el cliente vinculado." });
    return;
  }
  try {
    if (needsMarket) {
      const marketExists = await pool.query(
        "SELECT id FROM markets WHERE id=$1 LIMIT 1",
        [value(input, "marketId")],
      );
      if (!marketExists.rows.length) {
        res.status(400).json({ message: "Selecciona un Mercado activo para este usuario." });
        return;
      }
    }
    if (role === "CLIENTE") {
      const clientExists = await pool.query(
        "SELECT id FROM clients WHERE id=$1 LIMIT 1",
        [value(input, "clientId")],
      );
      if (!clientExists.rows.length) {
        res.status(400).json({ message: "Selecciona un Cliente activo para esta cuenta." });
        return;
      }
    }
    const existing = await pool.query("SELECT id FROM users WHERE dni=$1", [
      dni,
    ]);
    if (existing.rows.length) {
      res.status(409).json({ message: "Ya existe un usuario con este DNI." });
      return;
    }
    const userRecord: StoredRecord = {
      ...input,
      id: value(input, "id") || `USR-${randomUUID()}`,
      dni,
      name,
      role,
      roleLabel: value(input, "roleLabel") || role,
      status: "ACTIVO",
      updatedAt: new Date().toISOString(),
    };
    await upsertRecord(pool as unknown as QueryClient, "users", userRecord);
    res.status(201).json({
      user: publicUser(userRecord),
    });
  } catch (error) {
    req.log.error({ err: error }, "Unable to create user");
    res.status(500).json({ message: "No se pudo crear el usuario." });
  }
});

router.delete(
  "/app-storage/admin/markets/:id",
  async (req, res): Promise<void> => {
    if (!(await authorizedCatalogActor(req))) {
      res.status(403).json({ message: "Solo Analista y Admin pueden eliminar mercados." });
      return;
    }
    const id = String(req.params.id || "").trim();
    if (!id) {
      res.status(400).json({ message: "El mercado es obligatorio." });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockInventoryLedger(client as unknown as QueryClient);
      const exists = await client.query("SELECT id FROM markets WHERE id=$1 FOR UPDATE", [id]);
      if (!exists.rows.length) {
        await client.query("ROLLBACK");
        res.status(404).json({ message: "El mercado no existe." });
        return;
      }
      for (const related of ["clients", "sales", "attendance", "inventory_movements"]) {
        const found = await client.query(
          `SELECT 1 FROM ${related} WHERE market_id=$1 LIMIT 1`,
          [id],
        );
        if (found.rows.length) {
          await client.query("ROLLBACK");
          res.status(409).json({
            message:
              "El mercado tiene registros relacionados. Reasígnalos antes de eliminarlo para no perder información.",
          });
          return;
        }
      }
      await client.query("DELETE FROM inventory WHERE market_id=$1", [id]);
      await client.query("DELETE FROM markets WHERE id=$1", [id]);
      await client.query(
        "INSERT INTO app_storage_tombstones (collection,record_id,deleted_at) VALUES ('markets',$1,now()) ON CONFLICT (collection,record_id) DO UPDATE SET deleted_at=now()",
        [id],
      );
      await client.query("COMMIT");
      res.json({ deleted: id, snapshot: await readSnapshot() });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      req.log.error({ err: error }, "Unable to delete market");
      res.status(500).json({ message: "No se pudo eliminar el mercado." });
    } finally {
      client.release();
    }
  },
);

router.post("/app-storage/admin/clients", async (req, res): Promise<void> => {
  if (!(await authorizedCatalogActor(req))) {
    res.status(403).json({ message: "Solo Analista y Admin pueden administrar clientes." });
    return;
  }
  const input = req.body?.client;
  const category = isRecord(input)
    ? value(input, "category").toUpperCase()
    : "";
  if (
    !isRecord(input) ||
    !value(input, "name") ||
    !value(input, "marketId") ||
    !category
  ) {
    res
      .status(400)
      .json({ message: "El cliente requiere nombre, mercado y categoría." });
    return;
  }
  const id = value(input, "id") || randomUUID();
  let code = value(input, "code");
  const clientRecord: StoredRecord = {
    id,
    code,
    name: value(input, "name").trim(),
    phone: value(input, "phone") || undefined,
    category,
    marketId: value(input, "marketId"),
    status:
      value(input, "status").toUpperCase() === "INACTIVO"
        ? "INACTIVO"
        : "ACTIVO",
    updatedAt: new Date().toISOString(),
  };
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("LOCK TABLE clients IN SHARE ROW EXCLUSIVE MODE");
    const prior = await db.query("SELECT market_id,data FROM clients WHERE id=$1", [id]);
    const previous = prior.rows[0];
    const marketExists = await db.query(
      "SELECT id FROM markets WHERE id=$1 AND (status='ACTIVO' OR id=$2) LIMIT 1",
      [clientRecord.marketId, previous?.market_id || ""],
    );
    if (!marketExists.rows.length)
      throw new Error("Selecciona un Mercado activo.");

    const categoryExists = await db.query(
      "SELECT id FROM client_categories WHERE id=$1 AND (status='ACTIVO' OR id=$2) LIMIT 1",
      [category, previous?.data?.category || ""],
    );
    if (!categoryExists.rows.length)
      throw new Error("Selecciona una categoría activa del catálogo.");

    const existing = await db.query("SELECT code FROM clients WHERE id=$1", [id]);
    if (existing.rows.length) {
      code = String(existing.rows[0].code);
    } else {
      const next = await db.query(
        "SELECT (COALESCE(MAX(substring(code FROM '^CLI-([0-9]+)$')::numeric),0)+1)::text AS n FROM clients"
      );
      code = "CLI-" + String(next.rows[0].n).padStart(6, "0");
    }
    clientRecord.code = code;
    const duplicateCode = await db.query(
      "SELECT id FROM clients WHERE UPPER(code)=UPPER($1) AND id<>$2 LIMIT 1",
      [code, id],
    );
    if (duplicateCode.rows.length)
      throw new Error("Ya existe otro cliente con este código.");

    await upsertRecord(db as unknown as QueryClient, "clients", clientRecord);
    await db.query("COMMIT");
    res
      .status(201)
      .json({ client: clientRecord });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to save client");
    res.status(409).json({
      message: error instanceof Error ? error.message : "No se pudo guardar el cliente.",
    });
  } finally {
    db.release();
  }
});

async function authorizedCatalogActor(req: Request) {
  const fromSession = sessionAdminActor(req);
  if (fromSession) return fromSession;
  const credentials = await pool.query(
    "SELECT id,role,data,password_hash,status FROM users WHERE dni=$1 LIMIT 1",
    [req.get("x-admin-dni") || ""],
  );
  const actor = credentials.rows[0];
  const actorData = isRecord(actor?.data) ? actor.data : {};
  const actorRole = String(actor?.role || value(actorData, "role") || "");
  if (
    !actor ||
    actor.status !== "ACTIVO" ||
    !["ADMIN", "ANALISTA"].includes(actorRole) ||
    !actor.password_hash ||
    !(await verifyPassword(req.get("x-admin-key") || "", actor.password_hash))
  )
    return null;
  return {
    id: String(actor.id),
    role: actorRole,
    data: actorData,
  };
}

router.post(
  "/app-storage/admin/catalog/:kind",
  async (req, res): Promise<void> => {
    if (!(await authorizedCatalogActor(req))) {
      res
        .status(403)
        .json({ message: "Solo Analista y Admin pueden modificar catálogos." });
      return;
    }
    const kind = String(req.params.kind || "");
    const input = req.body?.record;
    if (!isRecord(input) || !["products", "categories"].includes(kind)) {
      res.status(400).json({ message: "Catálogo no válido." });
      return;
    }
    const updatedAt = new Date().toISOString();
    try {
      if (kind === "categories") {
        const id = value(input, "id")
          .toUpperCase()
          .replace(/[^A-Z0-9_-]/g, "_");
        const name = value(input, "name").toUpperCase();
        if (!id || !name)
          throw new Error("La categoría requiere código y nombre.");
        const duplicateName = await pool.query(
          "SELECT id FROM client_categories WHERE UPPER(name)=UPPER($1) AND id<>$2 LIMIT 1",
          [name, id],
        );
        if (duplicateName.rows.length)
          throw new Error("Ya existe otra categoría con ese nombre.");
        const record = {
          id,
          name,
          status: value(input, "status") === "INACTIVO" ? "INACTIVO" : "ACTIVO",
          updatedAt,
        };
        await upsertRecord(
          pool as unknown as QueryClient,
          "categories",
          record,
        );
      } else {
        const sku = value(input, "sku").toUpperCase();
        const product = value(input, "product");
        const brand = value(input, "brand").toUpperCase();
        const weightKg = numeric(input, "weightKg");
        const unitPrice = Math.max(0, numeric(input, "unitPrice"));
        const saleModes = Array.isArray(input.saleModes)
          ? input.saleModes.filter((mode) =>
              ["UNIDADES", "PLANCHAS"].includes(String(mode)),
            )
          : [];
        if (!sku || !product || !brand || weightKg <= 0 || !saleModes.length)
          throw new Error(
            "El producto requiere SKU, nombre, marca, peso y al menos un tipo de venta.",
          );
        if (
          saleModes.includes("PLANCHAS") &&
          Math.floor(numeric(input, "unitsPerPlancha") || 0) <= 0
        )
          throw new Error(
            "Los productos habilitados para Planchas requieren Unidades por plancha mayor a cero.",
          );
        const presentationValue = value(input, "presentation").toUpperCase();
        const presentation = ["CAJA", "BOLSA", "LATA"].includes(presentationValue)
          ? presentationValue
          : "BOLSA";
        const unitMeasure = Math.max(
          1,
          Math.floor(numeric(input, "unitMeasure") || numeric(input, "unitsPerPackage") || 1),
        );
        const unitsPerPlancha = Math.max(
          1,
          Math.floor(numeric(input, "unitsPerPlancha") || 1),
        );
        const record = {
          sku,
          product,
          brand,
          presentation,
          unitMeasure,
          weightKg,
          saleModes,
          unitsPerPlancha,
          unitsPerPackage: unitMeasure,
          unitPrice,
          totalPrice: numeric(input, "totalPrice") || unitPrice * unitMeasure,
          status: value(input, "status") === "INACTIVO" ? "INACTIVO" : "ACTIVO",
          updatedAt,
        };
        await upsertRecord(
          pool as unknown as QueryClient,
          "productPrices",
          record,
        );
      }
      res.json({ saved: true, kind });
    } catch (error) {
      res.status(400).json({
        message:
          error instanceof Error
            ? error.message
            : "No se pudo guardar el catálogo.",
      });
    }
  },
);

router.delete(
  "/app-storage/admin/catalog/:kind/:id",
  async (req, res): Promise<void> => {
    if (!(await authorizedCatalogActor(req))) {
      res
        .status(403)
        .json({ message: "Solo Analista y Admin pueden modificar catálogos." });
      return;
    }
    const kind = String(req.params.kind || "");
    const id = String(req.params.id || "").trim();
    if (!id || !["products", "categories"].includes(kind)) {
      res.status(400).json({ message: "Catálogo no válido." });
      return;
    }
    try {
      if (kind === "categories") {
        const used = await pool.query(
          "SELECT 1 FROM clients WHERE data->>'category'=$1 LIMIT 1",
          [id],
        );
        if (used.rows.length) {
          const current = await pool.query(
            "SELECT data FROM client_categories WHERE id=$1",
            [id],
          );
          const record = {
            ...(current.rows[0]?.data || {}),
            id,
            status: "INACTIVO",
            updatedAt: new Date().toISOString(),
          };
          await upsertRecord(
            pool as unknown as QueryClient,
            "categories",
            record,
          );
        } else
          await pool.query("DELETE FROM client_categories WHERE id=$1", [id]);
      } else {
        const used = await pool.query(
          `SELECT 1
             FROM sale_items
            WHERE sku=$1
            LIMIT 1`,
          [id],
        );
        const legacyUsed = used.rows.length
          ? used
          : await pool.query(
              `SELECT 1
                 FROM sales
                WHERE data->'unitPrices' ? $1
                   OR EXISTS (
                     SELECT 1
                       FROM jsonb_array_elements(COALESCE(data->'planchaLines','[]'::jsonb)) line
                      WHERE line->>'sku'=$1
                   )
                LIMIT 1`,
              [id],
            );
        if (legacyUsed.rows.length) {
          const current = await pool.query(
            "SELECT data FROM product_prices WHERE sku=$1",
            [id],
          );
          const record = {
            ...(current.rows[0]?.data || {}),
            sku: id,
            status: "INACTIVO",
            updatedAt: new Date().toISOString(),
          };
          await upsertRecord(
            pool as unknown as QueryClient,
            "productPrices",
            record,
          );
        } else
          await pool.query("DELETE FROM product_prices WHERE sku=$1", [id]);
      }
      res.json({ snapshot: await readSnapshot() });
    } catch (error) {
      req.log.error({ err: error }, "Unable to delete catalog record");
      res
        .status(500)
        .json({ message: "No se pudo retirar el registro del catálogo." });
    }
  },
);

router.delete(
  "/app-storage/admin/clients/:id",
  async (req, res): Promise<void> => {
    if (!(await authorizedCatalogActor(req))) {
      res.status(403).json({ message: "Solo Analista y Admin pueden eliminar clientes." });
      return;
    }
    const id = String(req.params.id || "").trim();
    if (!id) {
      res.status(400).json({ message: "El cliente es obligatorio." });
      return;
    }
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      const found = await db.query(
        "SELECT id FROM clients WHERE id=$1 FOR UPDATE",
        [id],
      );
      if (!found.rows.length) {
        await db.query("ROLLBACK");
        res.status(404).json({ message: "El cliente no existe." });
        return;
      }

      const directRelations = [
        ["sales", "client_id"],
        ["attendance", "client_id"],
        ["trade_approvals", "client_id"],
        ["session_closures", "client_id"],
      ] as const;
      for (const [table, column] of directRelations) {
        const related = await db.query(
          `SELECT 1 FROM ${table} WHERE ${column}=$1 LIMIT 1`,
          [id],
        );
        if (related.rows.length)
          throw new Error(
            "El cliente tiene historial operativo. Cámbialo a INACTIVO en lugar de eliminarlo.",
          );
      }

      const linkedUser = await db.query(
        "SELECT 1 FROM users WHERE data->>'clientId'=$1 LIMIT 1",
        [id],
      );
      if (linkedUser.rows.length)
        throw new Error(
          "El cliente está vinculado a una cuenta de usuario. Desvincúlala antes de eliminarlo.",
        );

      const linkedAssignment = await db.query(
        "SELECT 1 FROM assignments WHERE $1 = ANY(client_ids) LIMIT 1",
        [id],
      );
      if (linkedAssignment.rows.length)
        throw new Error(
          "El cliente está incluido en una asignación. Retíralo de Asignaciones antes de eliminarlo.",
        );

      await db.query(
        "INSERT INTO app_storage_tombstones (collection,record_id,deleted_at) VALUES ('clients',$1,now()) ON CONFLICT (collection,record_id) DO UPDATE SET deleted_at=now()",
        [id],
      );
      await db.query("DELETE FROM clients WHERE id=$1", [id]);
      await db.query("COMMIT");
      res.json({ deleted: id, snapshot: await readSnapshot() });
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      req.log.error({ err: error }, "Unable to delete client");
      res.status(409).json({
        message: error instanceof Error ? error.message : "No se pudo eliminar el cliente.",
      });
    } finally {
      db.release();
    }
  },
);

// Administrative sales use the promoter as owner and retain the authenticated creator.
router.post("/app-storage/admin/sales", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor) {
    res.status(403).json({
      message: "Solo Analista y Admin pueden registrar ventas de promotores.",
    });
    return;
  }
  const input = req.body?.sale;
  if (!isRecord(input)) {
    res.status(400).json({ message: "Venta no válida." });
    return;
  }
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    if (
      !(await lockAndValidateCatalogRevision(
        db as unknown as QueryClient,
        req.get("x-catalog-revision") || null,
      ))
    )
      throw new Error("Actualiza la aplicación antes de registrar la venta.");
    const id = value(input, "id");
    if (!id.startsWith("VTA-")) throw new Error("Código de venta no válido.");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `sale:${id}`,
    ]);
    await lockInventoryLedger(db as unknown as QueryClient);
    const existing = await db.query("SELECT data FROM sales WHERE id=$1", [id]);
    if (existing.rows.length) {
      if (existing.rows[0].data.createdById !== actor.id)
        throw new Error("El código de venta ya existe.");
      await db.query("COMMIT");
      res.json({ sale: existing.rows[0].data, snapshot: await readSnapshot() });
      return;
    }
    const promoterResult = await db.query(
      "SELECT data,status FROM users WHERE id=$1 FOR UPDATE",
      [value(input, "promoterId")],
    );
    const promoter = promoterResult.rows[0];
    if (
      !promoter ||
      promoter.status !== "ACTIVO" ||
      !["PROMOTOR", "PROMOTOR PERMANENTE", "PROMOTOR ROTATIVO"].includes(
        promoter.data.role,
      )
    )
      throw new Error("Selecciona un promotor activo.");
    const assigned = await db.query(
      "SELECT market_ids,client_ids FROM assignments WHERE promoter_id=$1 OR (promoter_dni=$2 AND promoter_dni <> '') ORDER BY (promoter_id=$1) DESC LIMIT 1",
      [value(input, "promoterId"), promoter.data.dni || ""],
    );
    const assignment = assigned.rows[0];
    const allowedMarkets = assignment
      ? assignment.market_ids
      : promoter.data.marketId
        ? [promoter.data.marketId]
        : [];
    if (
      !Array.isArray(allowedMarkets) ||
      !allowedMarkets.includes(value(input, "marketId")) ||
      (assignment &&
        (!Array.isArray(assignment.client_ids) ||
          !assignment.client_ids.includes(value(input, "clientId"))))
    )
      throw new Error(
        "El mercado o cliente no está asignado al promotor seleccionado.",
      );
    const customer = await db.query(
      "SELECT id FROM clients WHERE id=$1 AND market_id=$2",
      [value(input, "clientId"), value(input, "marketId")],
    );
    const market = await db.query(
      "SELECT data FROM markets WHERE id=$1",
      [value(input, "marketId")],
    );
    if (!customer.rows.length || !market.rows.length)
      throw new Error("Selecciona un cliente del mercado elegido.");
    const marketData = isRecord(market.rows[0].data) ? market.rows[0].data : {};
    const zoneWithoutCanje = await saleNoCanjeZone(db as unknown as QueryClient, input, marketData);
    const juliacaWithoutCanje = Boolean(zoneWithoutCanje);
    // "Venta sin canjes" elegida por la promotora: solo se registra la venta del Panetón.
    const ventaSinCanjes = !juliacaWithoutCanje && canjeProgramOf(input) === NO_CANJE_PROGRAM_ID;
    // Zona y mínimo de planchas por zona (módulo Dinámicas). Ej. Tacna: la versión Nueva por debajo
    // de 4 planchas no se registra con canje; debe usarse la Antigua.
    const minimumBlocked = juliacaWithoutCanje
      ? null
      : await assertCanjeProgramAllowed(db as unknown as QueryClient, input, marketData, { checkDate: false });
    if (!ventaSinCanjes && minimumBlocked && hasRedemptionConsumption(input))
      throw new Error(CANJE_EXCLUSION_MESSAGE.TACNA_MENOS_4);
    const productExclusion = juliacaWithoutCanje
      ? null
      : ventaSinCanjes
        ? ("VENTA_SIN_CANJES" as const)
        : await productCanjeExclusion(db as unknown as QueryClient, input);
    // Variable con nombre histórico: aquí significa "esta venta va sin canje".
    const punoWithoutCanje = juliacaWithoutCanje || Boolean(productExclusion);
    if (zoneWithoutCanje) {
      input.marketRegion = value(marketData, "region");
      input.marketDepartment = value(marketData, "department");
      enforceSaleWithoutCanje(input, zoneWithoutCanje);
    } else if (productExclusion) {
      enforceSaleWithoutCanje(input, productExclusion);
    } else {
      requireFinalClientForCanje(input);
    }
    if (punoWithoutCanje && !ventaSinCanjes) input.canjeProgram = DEFAULT_PROGRAM_ID;
    // Dinámicas que dan canje por cada unidad (ej. Excepcional: 1 Spaghetti por unidad).
    const unitTiers = programConfigOf(canjeProgramOf(input)).units;
    const exceptionalProgram = unitTiers.length === 1 && unitTiers[0].perUnit;
    const date = new Date(value(input, "date"));
    // Vigencia y estado de la dinámica (ej. versiones Nuevas solo desde el 25/11).
    if (!punoWithoutCanje) {
      const program = programById(canjeProgramOf(input));
      if (program && !program.noCanje) {
        const availability = programAvailability(program, {
          date: Number.isNaN(date.getTime()) ? new Date() : date,
          mode: value(input, "mode"),
          planchas: numeric(input, "planchas"),
        });
        if (!availability.ok && (availability.reason === "VIGENCIA" || availability.reason === "ESTADO"))
          throw new Error(`${availability.message}${program.fallbackId ? ` Usa ${programLabel(program.fallbackId)}.` : ""}`);
      }
    }
    const units = Number(input.units);
    const planchas = Number(input.planchas);
    const mode = value(input, "mode");
    const inputPlanchaLines = Array.isArray(input.planchaLines)
      ? input.planchaLines.filter(isRecord)
      : [];
    const miniOnlyPlancha =
      inputPlanchaLines.length > 0 &&
      inputPlanchaLines.every((line) => isMiniHalfPlanchaLine(line));
    const miniEligibleUnits = inputPlanchaLines.reduce(
      (sum, line) =>
        sum +
        (isMiniHalfPlanchaLine(line)
          ? Math.max(0, Math.floor(numeric(line, "units")))
          : 0),
      0,
    );
    const validMiniHalfPlancha =
      mode === "PLANCHAS" &&
      miniOnlyPlancha &&
      miniEligibleUnits === 24 &&
      units === 24 &&
      planchas === 0.5;
    const validMiniFullPlancha =
      mode === "PLANCHAS" &&
      miniOnlyPlancha &&
      miniEligibleUnits === 48 &&
      units === 48 &&
      planchas === 1;
    // 1 plancha o más solo de minis (48 und por plancha): 4 Avenas fijas.
    const miniPlanchasCanje =
      mode === "PLANCHAS" &&
      miniOnlyPlancha &&
      Number.isInteger(planchas) &&
      planchas >= 1 &&
      units === planchas * 48 &&
      miniEligibleUnits === units;
    if (!Number.isFinite(date.getTime()) || date.getTime() > Date.now())
      throw new Error("La fecha de venta no puede estar vacía ni ser futura.");
    if (
      !Number.isInteger(units) ||
      units < 1 ||
      !["UNIDADES", "PLANCHAS"].includes(mode) ||
      (mode === "UNIDADES" && units > 5)
    )
      throw new Error("En unidades puedes registrar de 1 a 5.");
    const mix = isRecord(input.mix) ? input.mix : {};
    const prices = isRecord(input.unitPrices) ? input.unitPrices : {};
    if (
      !Object.keys(mix).length ||
      Object.entries(mix).some(
        ([, n]) => !Number.isInteger(Number(n)) || Number(n) < 0,
      ) ||
      Object.values(mix).reduce((sum: number, n) => sum + Number(n), 0) !==
        units
    )
      throw new Error("El mix debe sumar las unidades de la venta.");
    // Planchas según las unidades por plancha de cada producto
    // (catálogo; si falta: minis 48, demás 6).
    let planchaLinesMatch = false;
    if (mode === "PLANCHAS" && inputPlanchaLines.length) {
      const catalog = await catalogProductsBySku(
        db as unknown as QueryClient,
        inputPlanchaLines.map((line) => value(line, "sku")),
      );
      let lineUnits = 0;
      let expectedPlanchas = 0;
      for (const line of inputPlanchaLines) {
        const lineQty = Math.max(0, Math.floor(numeric(line, "units")));
        const configured = catalog.get(value(line, "sku").toUpperCase())?.unitsPerPlancha || 0;
        const perPlancha = configured > 0 ? configured : (await isMiniLine(line, catalog)) ? 48 : 6;
        lineUnits += lineQty;
        expectedPlanchas += lineQty / perPlancha;
      }
      planchaLinesMatch =
        lineUnits === units &&
        Math.abs(expectedPlanchas - planchas) < 1e-9 &&
        Number.isInteger(planchas) &&
        planchas >= 1;
    }
    if (
      mode === "PLANCHAS" &&
      !validMiniHalfPlancha &&
      !validMiniFullPlancha &&
      !planchaLinesMatch &&
      (!Number.isInteger(planchas) ||
        planchas < 1 ||
        units !== planchas * 6)
    )
      throw new Error(
        "La cantidad no corresponde a la plancha. En minis de 80/85 g se permiten 24 und (1/2 plancha) o 48 und (1 plancha).",
      );
    const amount = Number(input.amountSoles);
    if (!Number.isFinite(amount) || amount < 0)
      throw new Error("El importe de la venta no puede ser negativo.");
    const photoValid = (photo: string) => /^(https:\/\/|\/api\/)/.test(photo);
    const bonus = value(input, "bonus");
    if (
      !photoValid(value(input, "receiptPhoto")) ||
      (bonus && !photoValid(value(input, "exchangePhoto")))
    )
      throw new Error("Primero sube las fotografías de boleta y canje.");
    const count = Number(input.redemptionCount || 0);
    if (
      (bonus && (!Number.isInteger(count) || count < 1 || count > 3)) ||
      (!bonus && count !== 0) ||
      (!punoWithoutCanje &&
        !exceptionalProgram &&
        mode === "UNIDADES" &&
        bonus &&
        !value(input, "redemptionRuleId") &&
        count !== legacyUnitCanjeCount(units)) ||
      (count === 3 && !value(input, "comment"))
    )
      throw new Error("Número de canjes o justificación no válido.");
    const requestedSource = isRecord(input.redemptionItems)
      ? input.redemptionItems
      : {};
    const requested = Object.fromEntries(
      redemptionItemIds.map((item) => [
        item,
        Number(requestedSource[item] || 0),
      ]),
    );
    if (
      Object.values(requested).some((n) => !Number.isInteger(n) || n < 0) ||
      (!bonus && Object.values(requested).some((n) => n > 0)) ||
      (bonus && !Object.values(requested).some((n) => n > 0))
    )
      throw new Error("Los componentes del canje no son válidos.");
    const validatedRule = punoWithoutCanje
      ? null
      : await validateSubmittedRedemptionRule(
          db as unknown as QueryClient,
          input,
          date,
        );
    if (validatedRule) {
      input.redemptionRuleId = validatedRule.id;
      input.redemptionRuleCode = validatedRule.code;
      input.redemptionRuleName = validatedRule.name;
      input.redemptionRuleSnapshot = {
        code: validatedRule.code,
        name: validatedRule.name,
        items: validatedRule.items,
        accessory: validatedRule.accessory,
        appliedFactor: validatedRule.appliedFactor,
      };
    }
    // Sin Escala de Canje (respaldo, ej. minis): se valida con los bloques de la dinámica.
    if (!validatedRule && !punoWithoutCanje && bonus) {
      const expected = expectedProgramCanje(
        input,
        mode === "PLANCHAS" && inputPlanchaLines.length > 0 && inputPlanchaLines.every((line) => isMiniHalfPlanchaLine(line)),
      );
      if (redemptionItemIds.some((item) => (Number(requested[item]) || 0) !== (Number(expected[item]) || 0)))
        throw new Error(
          `${programLabel(canjeProgramOf(input))}: para esta venta corresponde ${describeItems(cleanItems(expected), itemNames()) || "sin canje"}.`,
        );
    }
    await applyWarehouseStockMovement(
      db as unknown as QueryClient,
      value(input, "marketId"),
      requested,
      "CANJE",
      String(actor.id),
      `SALE:${id}`,
    );
    const updatedAt = new Date().toISOString();
    const sale = {
      ...input,
      amountSoles: amount,
      date: date.toISOString(),
      updatedAt,
      promoterRole: promoter.data.role,
      promoterRoleLabel: promoter.data.roleLabel || promoter.data.role,
      createdById: actor.id,
      createdByRole: actor.role,
      administrative: true,
      status: "SINCRONIZADA",
    };
    await upsertRecord(db as unknown as QueryClient, "sales", sale);
    for (const item of redemptionItemIds) {
      if (!requested[item]) continue;
      await upsertRecord(db as unknown as QueryClient, "movements", {
        id: `CAN-${id}-${item}`,
        marketId: input.marketId,
        kind: "CANJE",
        itemId: item,
        quantity: requested[item],
        actorId: actor.id,
        actorName: actor.data.name,
        promoterId: input.promoterId,
        date: date.toISOString(),
        updatedAt,
        status: "SINCRONIZADA",
      });
    }
    await db.query("COMMIT");
    res.status(201).json({ sale, snapshot: await readSnapshot() });
  } catch (error) {
    await db.query("ROLLBACK");
    req.log.error({ err: error }, "Unable to create administrative sale");
    res.status(400).json({
      message:
        error instanceof Error ? error.message : "No se pudo guardar la venta.",
    });
  } finally {
    db.release();
  }
});

router.put("/app-storage/admin/sales/:id", async (req, res): Promise<void> => {
  const actor = await authorizedTradeActor(req);
  if (!actor) {
    res.status(403).json({
      message: "Solo Analista y Admin pueden editar ventas.",
    });
    return;
  }
  const id = String(req.params.id || "").trim();
  const input = req.body?.sale;
  const amountSoles = isRecord(input) ? Number(input.amountSoles) : Number.NaN;
  const saleDate = isRecord(input)
    ? new Date(value(input, "date"))
    : new Date(Number.NaN);
  if (
    !id ||
    !isRecord(input) ||
    !value(input, "clientId") ||
    !Number.isFinite(amountSoles) ||
    amountSoles < 0 ||
    Number.isNaN(saleDate.getTime())
  ) {
    res.status(400).json({
      message:
        "La venta requiere cliente, fecha válida e importe no negativo.",
    });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const revisionIsCurrent = await lockAndValidateCatalogRevision(
      client as unknown as QueryClient,
      req.get("x-catalog-revision") || null,
    );
    if (!revisionIsCurrent) {
      await client.query("ROLLBACK");
      res.status(409).json({
        message:
          "La información cambió. Actualiza la aplicación antes de editar nuevamente.",
      });
      return;
    }
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `sale:${id}`,
    ]);
    const existing = (await client.query(
      "SELECT promoter_id,market_id,data FROM sales WHERE id=$1 FOR UPDATE",
      [id],
    )) as unknown as {
      rows: Array<{
        promoter_id: string;
        market_id: string;
        data: StoredRecord;
      }>;
    };
    if (!existing.rows[0]) {
      await client.query("ROLLBACK");
      res.status(404).json({ message: "La venta no existe." });
      return;
    }
    const currentSale = existing.rows[0];
    const currentMarketResult = await client.query(
      "SELECT data FROM markets WHERE id=$1 LIMIT 1",
      [currentSale.market_id],
    );
    const currentMarketData = isRecord(currentMarketResult.rows[0]?.data)
      ? currentMarketResult.rows[0].data
      : {};
    const currentZone = await saleNoCanjeZone(
      client as unknown as QueryClient,
      isRecord(currentSale.data) ? currentSale.data : {},
      isRecord(currentMarketResult.rows[0]?.data) ? currentMarketData : null,
    );
    // Juliaca y Puno: siempre sin canje, también al editar ventas anteriores.
    const currentSaleData = isRecord(currentSale.data) ? currentSale.data : {};
    // Dinámica de la venta: se puede cambiar al editar (si no llega, se conserva la registrada).
    const currentProgram = canjeProgramOf(currentSaleData);
    const targetProgram = value(input, "canjeProgram") ? canjeProgramOf(input) : currentProgram;
    input.canjeProgram = targetProgram;
    const programChanged = targetProgram !== currentProgram;
    // "Venta sin canjes": solo la venta del Panetón (al elegirla se quita el canje y vuelve al Almacén).
    const ventaSinCanjesEdit = targetProgram === NO_CANJE_PROGRAM_ID;
    const punoWithoutCanje =
      currentZone === "JULIACA" ||
      currentZone === "PUNO" ||
      ventaSinCanjesEdit ||
      (currentZone !== null && !hasRedemptionConsumption(currentSaleData));
    const hasCanjeEditedFlag = Object.prototype.hasOwnProperty.call(
      input,
      "canjeEdited",
    );
    const canjeEdited = input.canjeEdited === true;
    delete input.canjeEdited;
    if (!punoWithoutCanje && programChanged) {
      try {
        await assertCanjeProgramAllowed(client as unknown as QueryClient, input, currentMarketData, { checkDate: false });
      } catch (error) {
        await client.query("ROLLBACK");
        res.status(400).json({ message: error instanceof Error ? error.message : "Mecánica no permitida en esta zona." });
        return;
      }
    }
    if (punoWithoutCanje) {
      enforceSaleWithoutCanje(input, currentZone || (ventaSinCanjesEdit ? "VENTA_SIN_CANJES" : "JULIACA"));
    } else {
      try {
        requireFinalClientForCanje(input);
      } catch (error) {
        await client.query("ROLLBACK");
        res.status(400).json({
          message:
            error instanceof Error
              ? error.message
              : "Nombre Cliente Final es obligatorio cuando existe canje.",
        });
        return;
      }
    }
    const editExclusion =
      !punoWithoutCanje &&
      !hasRedemptionConsumption(currentSale.data) &&
      hasRedemptionConsumption(input)
        ? ((await assertCanjeProgramAllowed(client as unknown as QueryClient, { ...currentSaleData, canjeProgram: targetProgram }, currentMarketData, { checkDate: false }).catch(() => null))
            ? ("TACNA_MENOS_4" as const)
            : null) ||
          (await productCanjeExclusion(client as unknown as QueryClient, currentSale.data))
        : null;
    if (editExclusion) {
      await client.query("ROLLBACK");
      res.status(400).json({ message: CANJE_EXCLUSION_MESSAGE[editExclusion] });
      return;
    }
    const saleMode = value(currentSale.data, "mode");
    const salePlanchas = Math.max(0, Math.floor(numeric(currentSale.data, "planchas")));
    const requestedAccessoryRaw = value(input, "planchaAccessory");
    const requestedAccessory =
      requestedAccessoryRaw === "MANDIL" ||
      requestedAccessoryRaw === "BATEA" ||
      requestedAccessoryRaw === "NINGUNO"
        ? requestedAccessoryRaw
        : saleMode === "PLANCHAS"
          ? value(currentSale.data, "planchaAccessory") || "NINGUNO"
          : "";
    const requestedMultiplier =
      saleMode === "PLANCHAS"
        ? Math.max(
            1,
            Math.min(
              4,
              Math.floor(
                numeric(input, "planchaMultiplier") ||
                  numeric(currentSale.data, "planchaMultiplier") ||
                  1,
              ),
            ),
          )
        : 1;
    if (saleMode === "PLANCHAS" && salePlanchas < 80 && requestedMultiplier !== 1) {
      await client.query("ROLLBACK");
      res.status(400).json({
        message: "El multiplicador solo puede ser mayor a x1 desde 80 planchas.",
      });
      return;
    }
    const movementPrefix = `CAN-${id}-`;
    const itemIds = redemptionItemIds;
    const requestedSource = isRecord(input.redemptionItems)
      ? input.redemptionItems
      : {};
    const requested = Object.fromEntries(
      redemptionItemIds.map((itemId) => [
        itemId,
        Math.max(0, Math.floor(Number(requestedSource[itemId]) || 0)),
      ]),
    );
    const currentRequestedSource = isRecord(currentSale.data.redemptionItems)
      ? currentSale.data.redemptionItems
      : {};
    const currentRequested = Object.fromEntries(
      redemptionItemIds.map((itemId) => [
        itemId,
        Math.max(
          0,
          Math.floor(Number(currentRequestedSource[itemId]) || 0),
        ),
      ]),
    );
    const canjeQuantitiesChanged = redemptionItemIds.some(
      (itemId) => currentRequested[itemId] !== requested[itemId],
    );
    const canjePresenceChanged =
      Boolean(value(currentSale.data, "bonus")) !== Boolean(value(input, "bonus"));
    const inferredCanjeChanged =
      canjeQuantitiesChanged || canjePresenceChanged;
    const canjeChanged =
      punoWithoutCanje ||
      programChanged ||
      (hasCanjeEditedFlag ? canjeEdited : inferredCanjeChanged);
    const shouldUpdateCanjeFields = canjeChanged;

    if (canjeChanged) {
      await restoreWarehouseStockMovements(
        client as unknown as QueryClient,
        `SALE:${id}`,
        currentSale.promoter_id,
      );
      if (value(input, "bonus")) {
        await applyWarehouseStockMovement(
          client as unknown as QueryClient,
          currentSale.market_id,
          requested,
          "CANJE",
          currentSale.promoter_id,
          `SALE:${id}`,
        );
      }
    }
    const updatedAt = new Date().toISOString();
    const sale = {
      ...currentSale.data,
      id,
      canjeProgram: targetProgram,
      ...(ventaSinCanjesEdit && !currentZone ? { noCanjeReason: "VENTA_SIN_CANJES" } : {}),
      ...(!punoWithoutCanje && programChanged ? { noCanjeReason: undefined } : {}),
      clientId: value(input, "clientId"),
      amountSoles,
      date: saleDate.toISOString(),
      comment: value(input, "comment") || undefined,
      bonus:
        punoWithoutCanje
          ? undefined
          : shouldUpdateCanjeFields
            ? value(input, "bonus") || undefined
            : value(currentSale.data, "bonus") || undefined,
      redemptionCount:
        punoWithoutCanje
          ? 0
          : shouldUpdateCanjeFields
            ? value(input, "bonus")
              ? Math.max(1, Math.floor(numeric(input, "redemptionCount")))
              : 0
            : Math.max(0, Math.floor(numeric(currentSale.data, "redemptionCount"))),
      redemptionItems:
        punoWithoutCanje
          ? undefined
          : shouldUpdateCanjeFields
            ? value(input, "bonus")
              ? requested
              : undefined
            : isRecord(currentSale.data.redemptionItems)
              ? currentSale.data.redemptionItems
              : undefined,
      redemptionRuleId:
        punoWithoutCanje
          ? undefined
          : shouldUpdateCanjeFields
            ? value(input, "redemptionRuleId") || undefined
            : value(currentSale.data, "redemptionRuleId") || undefined,
      redemptionRuleCode:
        punoWithoutCanje
          ? undefined
          : shouldUpdateCanjeFields
            ? value(input, "redemptionRuleCode") || undefined
            : value(currentSale.data, "redemptionRuleCode") || undefined,
      redemptionRuleName:
        punoWithoutCanje
          ? undefined
          : shouldUpdateCanjeFields
            ? value(input, "redemptionRuleName") || undefined
            : value(currentSale.data, "redemptionRuleName") || undefined,
      redemptionRuleSnapshot:
        punoWithoutCanje
          ? undefined
          : shouldUpdateCanjeFields
            ? isRecord(input.redemptionRuleSnapshot)
              ? input.redemptionRuleSnapshot
              : undefined
            : isRecord(currentSale.data.redemptionRuleSnapshot)
              ? currentSale.data.redemptionRuleSnapshot
              : undefined,
      planchaAccessory:
        saleMode === "PLANCHAS"
          ? punoWithoutCanje
            ? "NINGUNO"
            : shouldUpdateCanjeFields
              ? requestedAccessory
              : value(currentSale.data, "planchaAccessory") || undefined
          : undefined,
      planchaMultiplier:
        saleMode === "PLANCHAS"
          ? punoWithoutCanje
            ? 1
            : shouldUpdateCanjeFields
              ? requestedMultiplier
              : Math.max(1, Math.floor(numeric(currentSale.data, "planchaMultiplier")) || 1)
          : undefined,
      receiptPhoto: value(input, "receiptPhoto"),
      exchangePhoto:
        punoWithoutCanje
          ? undefined
          : shouldUpdateCanjeFields
            ? value(input, "bonus")
              ? value(input, "exchangePhoto") || undefined
              : undefined
            : value(currentSale.data, "exchangePhoto") || undefined,
      status: "SINCRONIZADA",
      updatedAt,
    };
    await client.query(
      `UPDATE sales
       SET client_id=$2,amount_soles=$3,sale_date=$4,status='SINCRONIZADA',
           receipt_photo=$5,exchange_photo=$6,redemption_rule_id=$7,
           data=$8,record_updated_at=$9,updated_at=now()
       WHERE id=$1`,
      [
        id,
        sale.clientId,
        amountSoles,
        saleDate,
        sale.receiptPhoto || null,
        sale.exchangePhoto || null,
        sale.redemptionRuleId || null,
        sale,
        updatedAt,
      ],
    );
    await replaceSaleItems(client as unknown as QueryClient, id, sale, {
      allowLegacyWithoutSku: true,
    });
    if (canjeChanged) {
      await client.query(
        "DELETE FROM inventory_movements WHERE kind='CANJE' AND left(id,length($1))=$1",
        [movementPrefix],
      );
    }
    for (const itemId of itemIds) {
      if (!canjeChanged || punoWithoutCanje || !requested[itemId]) continue;
      const movement = {
        id: `${movementPrefix}${itemId}`,
        marketId: currentSale.market_id,
        kind: "CANJE",
        itemId,
        quantity: requested[itemId],
        actorId: currentSale.promoter_id,
        actorName: "Promotor",
        promoterId: currentSale.promoter_id,
        date: updatedAt,
        status: "SINCRONIZADA",
      };
      await client.query(
        `INSERT INTO inventory_movements (id,market_id,kind,item_id,quantity,actor_id,movement_date,status,data,record_updated_at)
         VALUES ($1,$2,'CANJE',$3,$4,$5,$6,'SINCRONIZADA',$7,$8)`,
        [
          movement.id,
          movement.marketId,
          itemId,
          movement.quantity,
          movement.actorId,
          updatedAt,
          movement,
          updatedAt,
        ],
      );
    }
    await client.query("COMMIT");
    res.json({ sale, snapshot: await readSnapshot() });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    req.log.error({ err: error }, "Unable to update sale");
    res.status(500).json({
      message:
        error instanceof Error
          ? error.message
          : "No se pudo editar la venta.",
    });
  } finally {
    client.release();
  }
});

router.delete(
  "/app-storage/admin/sales/:id",
  async (req, res): Promise<void> => {
    const actor = await authorizedTradeActor(req);
    if (!actor) {
      res.status(403).json({
        message: "Solo Analista y Admin pueden eliminar ventas.",
      });
      return;
    }
    const id = String(req.params.id || "").trim();
    if (!id) {
      res.status(400).json({ message: "La venta es obligatoria." });
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const revisionIsCurrent = await lockAndValidateCatalogRevision(
        client as unknown as QueryClient,
        req.get("x-catalog-revision") || null,
      );
      if (!revisionIsCurrent) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message:
            "La información cambió. Actualiza la aplicación antes de eliminar nuevamente.",
        });
        return;
      }
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`sale:${id}`],
      );
      await lockInventoryLedger(client as unknown as QueryClient);
      const saleResult = await client.query(
        "SELECT id FROM sales WHERE id=$1 FOR UPDATE",
        [id],
      );
      const saleExisted = Boolean(saleResult.rows[0]);
      const movementPrefix = `CAN-${id}-`;
      const movementResult = (await client.query(
        `SELECT market_id,item_id,quantity,data
       FROM inventory_movements
       WHERE kind='CANJE' AND left(id,length($1))=$1
       FOR UPDATE`,
        [movementPrefix],
      )) as unknown as {
        rows: Array<{
          market_id: string;
          item_id: string | null;
          quantity: number;
          data: StoredRecord;
        }>;
      };
      // inventory es histórico: no se recalcula ni restaura saldo legacy al borrar una venta.
            await restoreWarehouseStockMovements(client as unknown as QueryClient, `SALE:${id}`, "ADMIN");
      await client.query(
        "DELETE FROM inventory_movements WHERE kind='CANJE' AND left(id,length($1))=$1",
        [movementPrefix],
      );
      await client.query(
        `INSERT INTO app_storage_tombstones (collection,record_id,deleted_at)
       VALUES ('sales',$1,now())
       ON CONFLICT (collection,record_id) DO UPDATE SET deleted_at=now(),updated_at=now()`,
        [id],
      );
      await client.query("DELETE FROM sale_items WHERE sale_id=$1", [id]);
      await client.query("DELETE FROM sales WHERE id=$1", [id]);
      await client.query("COMMIT");
      res.json({
        deleted: id,
        saleExisted,
        restoredCanjeMovements: movementResult.rows.length,
        snapshot: await readSnapshot(),
      });
    } catch (error) {
      await client.query("ROLLBACK");
      req.log.error({ err: error }, "Unable to delete sale");
      res.status(500).json({ message: "No se pudo eliminar la venta." });
    } finally {
      client.release();
    }
  },
);

router.get("/app-storage/admin/canjes", async (_req, res): Promise<void> => {
  try {
    const snapshot = await readSnapshot();
    res.json({ canjes: canjeSnapshot(snapshot) });
  } catch {
    res.status(500).json({ message: "No se pudieron leer los canjes." });
  }
});

router.post("/app-storage/admin/canjes", async (_req, res): Promise<void> => {
  res.status(409).json({
    message:
      "El stock ya no se asigna a promotores. Recarga el stock desde Almacén; los canjes se generan únicamente desde Ventas.",
  });
});

router.delete(
  "/app-storage/admin/canjes/:source/:id",
  async (_req, res): Promise<void> => {
    res.status(409).json({
      message:
        "Los canjes asociados a una venta se retiran editando la Venta. Esta ruta legado está deshabilitada para evitar borrar ventas o alterar stock fuera del flujo de Almacén.",
    });
  },
);

router.put(
  "/app-storage/admin/degustaciones/movement/:id",
  async (req, res): Promise<void> => {
    const actor = await authorizedWarehouseActor(req);
    if (!actor) {
      res.status(403).json({ message: "Solo Admin o Analista puede editar degustaciones." });
      return;
    }
    const id = String(req.params.id || "").trim();
    const input = isRecord(req.body?.record) ? req.body.record : {};
    const productId = value(input, "degustacionProductId");
    const quantity = Math.max(0, Math.trunc(Number(input.quantity) || 0));
    const maxQuantity =
      productId === "PANETON_900G" || productId === "PANETON"
        ? 2
        : productId === "PANETON_85G"
          ? 8
          : 0;
    if (!id || !maxQuantity || quantity > maxQuantity) {
      res.status(400).json({
        message: "Presentación o cantidad de degustación no válida.",
      });
      return;
    }

    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await lockInventoryLedger(db as unknown as QueryClient);
      const found = await db.query(
        "SELECT market_id,quantity,movement_date,data FROM inventory_movements WHERE id=$1 FOR UPDATE",
        [id],
      );
      const current = found.rows[0];
      if (!current || value(current.data as StoredRecord, "kind") !== "DEGUSTACION")
        throw new Error("La degustación no existe o no es operativa.");

      const currentData = isRecord(current.data) ? current.data : {};
      const promoterId =
        value(currentData, "promoterId") ||
        value(currentData, "actorId") ||
        actor.id;
      const marketId = String(current.market_id || "");
      const movementDate = new Date(String(current.movement_date)).toISOString();

      await restoreWarehouseStockMovements(
        db as unknown as QueryClient,
        `DEGUSTACION:${id}`,
        actor.id,
      );
      if (quantity > 0) await applyWarehouseStockMovement(
        db as unknown as QueryClient,
        marketId,
        { [productId === "PANETON" ? "PANETON_900G" : productId]: quantity },
        "DEGUSTACION",
        promoterId,
        `DEGUSTACION:${id}`,
      );

      const updatedAt = new Date().toISOString();
      const nextData = {
        ...currentData,
        degustacionProductId: productId === "PANETON" ? "PANETON_900G" : productId,
        degustacionProductLabel:
          productId === "PANETON_85G" ? "Panetón 85 g" : "Panetón 900 g",
        quantity,
        updatedAt,
      };
      await db.query(
        `UPDATE inventory_movements
            SET quantity=$2,
                item_id=NULL,
                data=$3,
                record_updated_at=$4,
                updated_at=now()
          WHERE id=$1`,
        [id, quantity, nextData, updatedAt],
      );
      await recalculateDegustacionClosure(
        db as unknown as QueryClient,
        promoterId,
        marketId,
        movementDate,
      );
      await db.query("COMMIT");
      res.json({ record: nextData, snapshot: await readSnapshot() });
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      req.log.error({ err: error }, "Unable to edit degustacion");
      res.status(409).json({
        message: error instanceof Error ? error.message : "No se pudo editar la degustación.",
      });
    } finally {
      db.release();
    }
  },
);

router.delete(
  "/app-storage/admin/degustaciones/:source/:id",
  async (req, res): Promise<void> => {
    const actor = await authorizedWarehouseActor(req);
    if (!actor) {
      res.status(403).json({ message: "Solo Admin o Analista puede eliminar degustaciones." });
      return;
    }
    const source = String(req.params.source || "");
    const id = String(req.params.id || "").trim();
    if (source !== "movement" || !id) {
      res.status(400).json({ message: "El origen de la degustación no es válido." });
      return;
    }
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await lockInventoryLedger(db as unknown as QueryClient);
      const result = await db.query(
        "SELECT market_id,quantity,movement_date,data FROM inventory_movements WHERE id=$1 FOR UPDATE",
        [id],
      );
      const movement = result.rows[0];
      if (!movement) throw new Error("La degustación ya no existe.");
      const movementData = isRecord(movement.data) ? movement.data : {};
      if (value(movementData, "kind") !== "DEGUSTACION")
        throw new Error("El registro no corresponde a una degustación operativa.");

      const promoterId =
        value(movementData, "promoterId") ||
        value(movementData, "actorId") ||
        actor.id;
      const marketId = String(movement.market_id || "");
      const movementDate = new Date(String(movement.movement_date)).toISOString();

      await restoreWarehouseStockMovements(
        db as unknown as QueryClient,
        `DEGUSTACION:${id}`,
        actor.id,
      );
      await db.query("DELETE FROM inventory_movements WHERE id=$1", [id]);
      await recalculateDegustacionClosure(
        db as unknown as QueryClient,
        promoterId,
        marketId,
        movementDate,
      );
      await db.query("COMMIT");
      res.json({ deleted: id, source, snapshot: await readSnapshot() });
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      req.log.error({ err: error }, "Unable to delete degustacion");
      res.status(409).json({
        message: error instanceof Error ? error.message : "No se pudo eliminar la degustación.",
      });
    } finally {
      db.release();
    }
  },
);

router.post("/app-storage/admin/cleanup", async (_req, res): Promise<void> => {
  res.status(409).json({
    message:
      "Limpieza masiva deshabilitada para proteger la información de producción. Usa edición/eliminación individual con validación de relaciones.",
  });
});

router.post("/app-storage/login", async (req, res): Promise<void> => {
  const dni = String(req.body?.dni ?? "").trim();
  const password = String(req.body?.password ?? "");
  if (!/^\d{8}$/.test(dni) || !password) {
    res.status(400).json({ message: "DNI y clave son obligatorios." });
    return;
  }
  try {
    const result = await pool.query(
      "SELECT id,role,data,password_hash,status FROM users WHERE dni=$1 LIMIT 1",
      [dni],
    );
    const row = result.rows[0];
    if (
      !row ||
      row.status !== "ACTIVO" ||
      !row.password_hash ||
      !(await verifyPassword(password, row.password_hash))
    ) {
      res.status(401).json({ message: "DNI o clave incorrectos." });
      return;
    }
    // El pase permite al celular identificarse en cada petición sin reenviar la clave.
    res.json({ user: publicUser(row.data as StoredRecord), token: await issueSessionToken(row) });
  } catch (error) {
    req.log.error({ err: error }, "Unable to validate login");
    res.status(500).json({ message: "No se pudo validar el acceso." });
  }
});

export default router;
