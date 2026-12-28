import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  DEFAULT_CANJE_ITEMS,
  DEFAULT_CANJE_PROGRAMS,
  DEFAULT_PROGRAM_CONFIGS,
  DEFAULT_PROGRAM_ID,
  EMPTY_PROGRAM_CONFIG,
  NO_CANJE_PROGRAM_ID,
  canjeCode,
  compareProgramRules,
  computeCanjeFromConfig,
  describeItems,
  generateProgramRules,
  programConfigErrors,
  ruleProgramId,
  normalizeProgramConfig,
  normalizeColor,
  normalizeProgramDef,
  programAllowedInLocation,
  programColor,
  programAvailability,
  programConfigItemIds,
  resolveEffectiveProgram,
  sortedPrograms,
  type CanjeItemDef,
  type CanjeProgramDef,
  type CanjeRuleRow,
  type LocationLike,
  type ProgramConfig,
} from "@workspace/canje";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Clock3,
  Download,
  FileSpreadsheet,
  Gift,
  House,
  LogOut,
  MapPin,
  Minus,
  Moon,
  PackageCheck,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  ChevronDown,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Store,
  Sun,
  Trash2,
  Truck,
  Upload,
  UserRound,
  Users,
  WifiOff,
  X,
  Ban,
  CircleCheck,
} from "lucide-react";

function appRandomId() {
  const cryptoApi = globalThis.crypto as Crypto & {
    randomUUID?: () => string;
  };
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  if (typeof cryptoApi?.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

type Role =
  | "ANALISTA"
  | "PROMOTOR"
  | "PROMOTOR ROTATIVO"
  | "PROMOTOR PERMANENTE"
  | "COORDINADOR"
  | "SUPERVISOR"
  | "TRADE"
  | "ADMIN"
  | "CLIENTE";
const promoterRoles: Role[] = [
  "PROMOTOR",
  "PROMOTOR ROTATIVO",
  "PROMOTOR PERMANENTE",
];
const selectablePromoterRoles: Role[] = [
  "PROMOTOR ROTATIVO",
  "PROMOTOR PERMANENTE",
];
function isPromoterRole(role?: Role) {
  return Boolean(role && promoterRoles.includes(role));
}
function isZoneManagerRole(role?: Role) {
  return isPromoterRole(role) || role === "COORDINADOR";
}
function isArchivedUser(user?: AppUser) {
  return Boolean(user?.catalogArchived || user?.sheetArchived);
}
type Status = "ACTIVO" | "INACTIVO";
type SyncStatus = "SINCRONIZADA" | "PENDIENTE";
type Market = {
  id: string;
  department: string;
  region?: string;
  province: string;
  district: string;
  name: string;
  status: Status;
  warehouseId?: string;
};

function normalizeLocationValue(input?: string) {
  return String(input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
}

function peruDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}


// Ventas sin canje: zona Juliaca (provincia San Román) y zona Puno (provincia o
// distrito Puno). Todo lo demás registra canje según la Tabla Canjes.
// Debe coincidir con noCanjeLocationZone / saleNoCanjeZone del servidor (api-server/src/routes/app-storage.ts).
type NoCanjeZone = "JULIACA" | "PUNO" | "CLIENTE";
const JULIACA_DISTRICTS = new Set(["JULIACA"]);
const JULIACA_PROVINCES = new Set(["SAN ROMAN", "JULIACA"]);
const PUNO_DISTRICTS = new Set(["PUNO"]);
const PUNO_PROVINCES = new Set(["PUNO"]);
// Clientes sin canje (código compacto, sin espacios ni guiones). VEGA - BELAUNDE
// volvió a tener canje; se deja la lista por si se necesita otro cliente.
const NO_CANJE_CLIENT_KEYS: string[] = [];
function noCanjeLocationZone(location: { name?: string; province?: string; district?: string }): "JULIACA" | "PUNO" | null {
  const district = normalizeLocationValue(location.district);
  const province = normalizeLocationValue(location.province);
  const name = normalizeLocationValue(location.name);
  if (JULIACA_DISTRICTS.has(district) || JULIACA_PROVINCES.has(province) || name.includes("JULIACA")) return "JULIACA";
  if (PUNO_DISTRICTS.has(district) || PUNO_PROVINCES.has(province) || name.includes("PUNO")) return "PUNO";
  return null;
}
function isNoCanjeLocation(location: { name?: string; province?: string; district?: string }) {
  return noCanjeLocationZone(location) !== null;
}
function isNoCanjeClient(client?: { name?: string } | null) {
  const name = normalizeLocationValue(client?.name).replace(/[^A-Z0-9]/g, "");
  return Boolean(name) && NO_CANJE_CLIENT_KEYS.some((key) => name.includes(key));
}
function noCanjeZoneOf(
  market?: Pick<Market, "name" | "province" | "district"> | null,
  client?: { name?: string } | null,
): NoCanjeZone | null {
  return (market ? noCanjeLocationZone(market) : null) || (isNoCanjeClient(client) ? "CLIENTE" : null);
}
function noCanjeZoneTitle(zone: NoCanjeZone | null, clientName = "") {
  if (zone === "JULIACA") return "Zona Juliaca";
  if (zone === "PUNO") return "Zona Puno";
  if (zone === "CLIENTE") return `Cliente ${clientName || "VEGA - BELAUNDE"}`;
  return "";
}
// Canje en ventas por unidad: los minis (Todinnito 85 g, Mini Costa Minions 80 g
// y Mini Costa Jurassic 80 g) no llevan canje. Todos los demás productos sí.
function unitProductAllowsCanje(sku?: string, label?: string) {
  return !isMiniHalfPlanchaProduct(sku, label);
}
const UNIT_NO_CANJE_TITLE = "Mini por unidad: venta sin canje";
const UNIT_NO_CANJE_DETAIL =
  "En ventas por unidad, Todinnito 85 g, Mini Costa Minions 80 g y Mini Costa Jurassic 80 g no llevan canje.";
function isNoCanjeMarket(market?: Pick<Market, "name" | "province" | "district"> | null) {
  return Boolean(market) && isNoCanjeLocation(market!);
}
type AppUser = {
  id: string;
  dni: string;
  name: string;
  role: Role;
  roleLabel?: string;
  marketId?: string;
  clientId?: string;
  password?: string;
  status: Status;
  tastingStock?: number;
  redemptionStock?: RedemptionStock;
  /** @deprecated compatibilidad con datos históricos anteriores */
  sheetArchived?: boolean;
  catalogArchived?: boolean;
};
type PromoterAssignment = {
  promoterId: string;
  promoterDni?: string;
  marketIds: string[];
  clientIds: string[];
  updatedAt: string;
};
type AssignmentRelationship = {
  key: string;
  promoter: AppUser;
  marketId: string;
  client: Client | null;
};
type ClientCategory = string;
type Category = {
  id: string;
  name: string;
  status: Status;
  updatedAt?: string;
};
type Client = {
  id: string;
  code: string;
  name: string;
  phone?: string;
  category?: ClientCategory;
  marketId: string;
  status: Status;
};
type SaleMode = "UNIDADES" | "PLANCHAS";
type TradeApproval = {
  id: string;
  promoterId: string;
  clientId: string;
  marketId: string;
  status: "PENDIENTE" | "APROBADA" | "RECHAZADA";
  requestedAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByName?: string;
  resolutionComment?: string;
  sale: Sale;
};
type ProductPrice = {
  sku: string;
  product: string;
  brand?: string;
  presentation?: "CAJA" | "BOLSA" | "LATA";
  unitMeasure?: number;
  weightKg?: number;
  saleModes?: SaleMode[];
  unitsPerPlancha?: number;
  unitsPerPackage: number;
  unitPrice: number;
  totalPrice: number;
  status?: Status;
  updatedAt: string;
};
// Dinámicas de canje: vienen del módulo Dinámicas (servidor) y se guardan para usar sin conexión.
type CanjeProgram = string;
type CanjeCatalog = { programs: CanjeProgramDef[]; items: CanjeItemDef[]; configs: Record<string, ProgramConfig> };
const CANJE_CATALOG_STORAGE_KEY = "bt-canje-catalog-v1";
let canjeCatalog: CanjeCatalog = {
  programs: DEFAULT_CANJE_PROGRAMS,
  items: DEFAULT_CANJE_ITEMS,
  configs: DEFAULT_PROGRAM_CONFIGS,
};
let canjeCatalogVersion = 0;
let canjeCatalogFetchedAt = 0;
const canjeCatalogListeners = new Set<(version: number) => void>();
function programById(id: string | undefined | null): CanjeProgramDef | null {
  return canjeCatalog.programs.find((program) => program.id === id) || null;
}
function programLabel(id: string | undefined | null): string {
  return programById(id)?.name || String(id || "Tradicional");
}
/** Color de un grupo de dinámicas (el de su primera versión): botones del selector y etiquetas en ventas. */
function groupColor(groupId: string | undefined | null): string {
  const first = sortedPrograms(canjePrograms()).find((program) => program.groupId === groupId);
  return programColor(first || (groupId ? { groupId, color: null } : null));
}
function programGroupColor(programId: string | undefined | null): string {
  const program = programById(programId);
  return program ? groupColor(program.groupId) : programColor(null);
}
/** Variables CSS del color de una dinámica (borde, fondo suave y texto). */
function dynColorStyle(color: string): CSSProperties {
  return { "--dyn": color, "--dyn-soft": `${color}1F`, "--dyn-line": `${color}73` } as CSSProperties;
}
/**
 * Falta en el almacén un producto propio de la dinámica (Batea, Mandil, Polo…) que su respaldo no usa:
 * se pasa sola al respaldo (ej. Tradicional nueva / Mandiles / Polos → Tradicional antigua).
 */
function missingItemFallback(programId: string, itemId: string): string | null {
  const fallbackId = programById(programId)?.fallbackId;
  if (!fallbackId || !programById(fallbackId)) return null;
  const blocks = programConfigOf(fallbackId).blocks;
  return Object.values(blocks).some((items) => (items[itemId] || 0) > 0) ? null : fallbackId;
}
/** "Tradicional antigua" / "Tradicional nueva": grupo + versión cuando la dinámica tiene versiones. */
function programFullLabel(id: string | undefined | null): string {
  const def = programById(id);
  if (!def) return programLabel(id);
  if (!def.versionName || def.versionName.toLowerCase() === def.groupName.toLowerCase()) return def.name;
  return def.groupName && def.versionName ? `${def.groupName} ${def.versionName.replace(/\s*\(.*\)\s*/g, "").toLowerCase()}` : def.name;
}
function programConfigOf(id: string | undefined | null): ProgramConfig {
  return (id && canjeCatalog.configs[id]) || EMPTY_PROGRAM_CONFIG;
}
function canjePrograms(): CanjeProgramDef[] {
  return canjeCatalog.programs;
}
function normalizeCanjeProgram(raw: unknown): CanjeProgram {
  return canjeCode(raw) || DEFAULT_PROGRAM_ID;
}
function applyCanjeCatalog(raw: unknown, persist = false) {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const programs = (Array.isArray(source.programs) ? source.programs : [])
    .map((program) => normalizeProgramDef(program, DEFAULT_CANJE_PROGRAMS.find((entry) => entry.id === (program as { id?: string })?.id)))
    .filter((program): program is CanjeProgramDef => Boolean(program));
  const items = (Array.isArray(source.items) ? source.items : [])
    .map((item) => {
      const record = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const id = canjeCode(record.id);
      return { id, name: String(record.name || id), status: record.status === "INACTIVO" ? "INACTIVO" : "ACTIVO", order: Number(record.order) || 100 } as CanjeItemDef;
    })
    .filter((item) => item.id);
  const configsSource = (source.configs && typeof source.configs === "object" ? source.configs : {}) as Record<string, unknown>;
  if (!programs.length || !items.length) return;
  canjeCatalog = {
    programs: sortedPrograms(programs),
    items: [...items].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)),
    configs: Object.fromEntries(programs.map((program) => [program.id, normalizeProgramConfig(configsSource[program.id])])),
  };
  // Mismo arreglo: lo usa toda la app (formularios de stock, canjes, reportes).
  redemptionItems.splice(0, redemptionItems.length, ...canjeCatalog.items.map((item) => ({ id: item.id, label: item.name })));
  canjeCatalogVersion += 1;
  if (persist) {
    try {
      localStorage.setItem(CANJE_CATALOG_STORAGE_KEY, JSON.stringify(source));
    } catch {
      /* sin espacio o modo privado: se usa el catálogo en memoria */
    }
  }
  for (const listener of canjeCatalogListeners) listener(canjeCatalogVersion);
}
async function reloadCanjeCatalog() {
  const response = await fetch("/api/app-storage/canje-catalog");
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((payload as { message?: string }).message || "No se pudieron leer las dinámicas.");
  canjeCatalogFetchedAt = Date.now();
  applyCanjeCatalog(payload, true);
  return canjeCatalog;
}
/** Vuelve a pintar cuando cambia el catálogo de dinámicas. */
function useCanjeCatalog() {
  const [version, setVersion] = useState(canjeCatalogVersion);
  useEffect(() => {
    canjeCatalogListeners.add(setVersion);
    if (Date.now() - canjeCatalogFetchedAt > 5 * 60_000) void reloadCanjeCatalog().catch(() => undefined);
    return () => {
      canjeCatalogListeners.delete(setVersion);
    };
  }, []);
  return version;
}
/** Grupos del selector (Tradicional, Solo Avena…): versiones activas que se pueden usar en este lugar y fecha. */
function canjeProgramGroups(context: { date: Date; warehouse?: LocationLike; market?: LocationLike }) {
  const groups = new Map<string, { id: string; name: string; programs: CanjeProgramDef[]; available: CanjeProgramDef[] }>();
  for (const program of sortedPrograms(canjePrograms())) {
    if (program.status !== "ACTIVO" || !programAllowedInLocation(program, context.warehouse, context.market)) continue;
    const group = groups.get(program.groupId) || { id: program.groupId, name: program.groupName, programs: [], available: [] };
    group.programs.push(program);
    const availability = programAvailability(program, { ...context, mode: "PLANCHAS", planchas: 999 });
    if (program.noCanje || availability.ok) group.available.push(program);
    groups.set(program.groupId, group);
  }
  return [...groups.values()].filter((group) => group.available.length);
}
function canjeGroupTestKey(groupId: string) {
  return groupId.toLowerCase().replace(/_/g, "-");
}

type Sale = {
  id: string;
  /** Escala elegida en almacenes con canje Excepcional (solo Spaghetti). */
  canjeProgram?: CanjeProgram;
  promoterId: string;
  promoterRole?: Role;
  promoterRoleLabel?: string;
  clientId: string;
  /** Puede estar vacío únicamente en ventas históricas. */
  finalClientName?: string;
  marketId: string;
  marketRegion?: string;
  marketDepartment?: string;
  // Venta registrada sin canje por zona (nombre histórico de la marca).
  punoWithoutCanje?: boolean;
  marketProvince?: string;
  marketDistrict?: string;
  mode: "UNIDADES" | "PLANCHAS";
  units: number;
  amountSoles: number;
  weightKg?: number;
  unitPrices?: Record<string, number>;
  presentation?: "CAJA" | "LATA" | "BOLSA";
  planchaType?: "FLAT" | "MIX";
  planchaLines?: Array<{
    sku: string;
    product: string;
    units: number;
    unitPrice: number;
    presentation: "CAJA" | "LATA" | "BOLSA";
  }>;
  planchas?: number;
  mix: Record<string, number>;
  bonus?: string;
  redemptionCount?: number;
  redemptionItems?: Partial<RedemptionStock>;
  redemptionRuleId?: string;
  redemptionRuleCode?: string;
  redemptionRuleName?: string;
  redemptionRuleSnapshot?: {
    code: string;
    name: string;
    items: Partial<RedemptionStock>;
    accessory?: "MANDIL" | "BATEA" | "NINGUNO";
    appliedFactor?: number;
  };
  /** Solo se envía desde edición Admin/Analista; el backend no lo persiste. */
  canjeEdited?: boolean;
  /** Cantidades teóricas de la dinámica; no necesariamente fueron descontadas del Almacén. */
  suggestedRedemptionItems?: Partial<RedemptionStock>;
  planchaAccessory?: "MANDIL" | "BATEA" | "NINGUNO";
  planchaMultiplier?: number;
  comment?: string;
  receiptPhoto: string;
  exchangePhoto?: string;
  date: string;
  updatedAt?: string;
  status: SyncStatus;
};
type RedemptionRule = {
  id: string;
  code: string;
  name: string;
  saleMode: "UNIDADES" | "PLANCHAS";
  quantityBasis: "UNITS" | "PLANCHAS";
  minQuantity: number;
  maxQuantity: number | null;
  minExclusive?: boolean;
  repeatable?: boolean;
  stepQuantity?: number | null;
  eligibleSkus: string[];
  accessory: "MANDIL" | "BATEA" | "NINGUNO";
  items: Partial<RedemptionStock>;
  validFrom?: string | null;
  validTo?: string | null;
  priority: number;
  status: Status;
  /** TRADICIONAL (por defecto) o EXCEPCIONAL (solo Spaghetti). */
  program?: CanjeProgram;
};

const UNIT_SALE_PRODUCTS = [
  { sku: "COSTA-800", label: "PANETON COSTA 800 GR", brand: "COSTA", weightKg: 0.8 },
  { sku: "COSTA-BOLSA-800", label: "PANETON COSTA BOLSA 800 GR", brand: "COSTA", weightKg: 0.8 },
  { sku: "TODINNO-TODINNITO", label: "PANETÓN TODINNO + TODINNITO", brand: "TODINNO", weightKg: 0.9 },
  { sku: "TODINNITO-85", label: "TODINNITO 85GR", brand: "TODINNITO", weightKg: 0.085 },
  { sku: "PASQUALINO-800", label: "PASQUALINO 800 GR.", brand: "PASQUALINO", weightKg: 0.8 },
  { sku: "TODINNO-900-BOLSA-TODINNITO", label: "PANETÓN TODINNO 900 GR BOLSA + TODINNITO", brand: "TODINNO", weightKg: 0.9 },
  { sku: "TODINNO-CHOCOTINNO-450", label: "PANETON TODINNO CHOCOTINNO 450GR.", brand: "TODINNO", weightKg: 0.45 },
  { sku: "MINI-COSTA-MINIONS-80", label: "MINI COSTA MINIONS 80G", brand: "COSTA", weightKg: 0.08 },
  { sku: "MINI-COSTA-JURASSIC-80", label: "MINI COSTA JURASSIC 80G", brand: "COSTA", weightKg: 0.08 },
  { sku: "TODINNO-LATA-900", label: "TODINNO LATA 900GR", brand: "TODINNO", weightKg: 0.9 },
  { sku: "TODINNITO-CHOCOTINNO-450", label: "PANETON TODINNITO + CHOTINNO 450", brand: "TODINNITO", weightKg: 0.45 },
  { sku: "TODINNITO-BOLSA", label: "PANETON TODINNITO BOLSA", brand: "TODINNITO", weightKg: 0.085 },
] as const;
const SALE_PRESENTATIONS = ["CAJA", "LATA", "BOLSA"] as const;
const PLANCHA_UNITS_BY_SKU: Record<string, number> = {
  "COSTA-800": 6,
  "COSTA-BOLSA-800": 6,
  "TODINNO-TODINNITO": 6,
  "TODINNITO-85": 48,
  "PASQUALINO-800": 6,
  "TODINNO-900-BOLSA-TODINNITO": 6,
  "TODINNO-CHOCOTINNO-450": 6,
  "MINI-COSTA-MINIONS-80": 48,
  "MINI-COSTA-JURASSIC-80": 48,
  "TODINNO-LATA-900": 6,
  "TODINNITO-CHOCOTINNO-450": 6,
  "TODINNITO-BOLSA": 6,
};

const MINI_HALF_PLANCHA_SKUS = new Set([
  "TODINNITO-85",
  "MINI-COSTA-MINIONS-80",
  "MINI-COSTA-JURASSIC-80",
]);

function isHistoricalMiniHalfPlanchaCanje(sale: Sale) {
  if (sale.bonus || sale.mode !== "PLANCHAS") return false;
  // Ventas registradas sin canje (marca guardada) o de la zona sin canje.
  if (
    sale.punoWithoutCanje ||
    isNoCanjeLocation({ province: sale.marketProvince, district: sale.marketDistrict })
  )
    return false;
  const lines = (sale.planchaLines || []).filter(
    (line) => Number(line.units) > 0,
  );
  if (!lines.length) return false;
  const totalMiniUnits = lines.reduce(
    (sum, line) => sum + Math.max(0, Number(line.units) || 0),
    0,
  );
  return (
    totalMiniUnits === 24 &&
    lines.every((line) => MINI_HALF_PLANCHA_SKUS.has(String(line.sku || "").trim()))
  );
}

function effectiveSaleBonus(sale: Sale) {
  return sale.bonus || (isHistoricalMiniHalfPlanchaCanje(sale) ? "2 Avena" : undefined);
}

function effectiveSaleRedemptionCount(sale: Sale) {
  return effectiveSaleBonus(sale)
    ? sale.redemptionCount || 1
    : 0;
}

function effectiveSaleRedemptionRequirements(sale: Sale) {
  return isHistoricalMiniHalfPlanchaCanje(sale)
    ? ({ AVENA: 2 } as Partial<RedemptionStock>)
    : saleRedemptionRequirements(sale);
}
function isMiniHalfPlanchaProduct(sku?: string, label?: string) {
  if (MINI_HALF_PLANCHA_SKUS.has(String(sku || "").trim())) return true;
  const normalized = `${sku || ""} ${label || ""}`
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
// Planchas solo de minis: 1/2 plancha (24 und) = 2 Avenas; 1 plancha o más
// (48 und por plancha) = 4 Avenas fijas.
const MINI_UNITS_PER_PLANCHA = 48;
const MINI_PLANCHA_AVENAS = 4;
/** SKU de referencia de un mini (las escalas usan estos códigos), aunque el catálogo use otro. */
function canonicalMiniSku(sku: string, label = "") {
  if (MINI_HALF_PLANCHA_SKUS.has(sku)) return sku;
  const normalized = `${sku} ${label}`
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
// Canje EXCEPCIONAL (solo Spaghetti): en todos los mercados, salvo zonas sin canje (Juliaca y Puno).
// Debe coincidir con exceptionalCanjeItems del servidor.
function redemptionRuleProgram(rule: Pick<RedemptionRule, "program">): CanjeProgram {
  return normalizeCanjeProgram(rule.program);
}
function scaleCanjeItems(items: Partial<RedemptionStock>, factor: number): Partial<RedemptionStock> {
  if (factor <= 1) return items;
  return Object.fromEntries(
    Object.entries(items).map(([key, qty]) => [key, (Number(qty) || 0) * factor]),
  ) as Partial<RedemptionStock>;
}
/** Canje por los bloques de la dinámica (respaldo cuando la Tabla Canjes no está cargada). */
function programFallbackCanje(
  programId: CanjeProgram,
  input: { mode: "UNIDADES" | "PLANCHAS"; units: number; planchas: number; miniOnly: boolean; accessory?: string; multiplier?: number },
): Partial<RedemptionStock> {
  const items = computeCanjeFromConfig(programConfigOf(programId), input) as Partial<RedemptionStock>;
  const factor =
    input.mode === "PLANCHAS" && input.planchas >= 80 && !input.miniOnly && programById(programId)?.multiplier !== false
      ? Math.max(1, Math.min(4, Number(input.multiplier) || 1))
      : 1;
  return scaleCanjeItems(items, factor);
}
const DEFAULT_PRODUCT_PRESENTATION_BY_SKU: Record<string, "CAJA" | "BOLSA" | "LATA"> = {
  "COSTA-800": "CAJA",
  "COSTA-BOLSA-800": "BOLSA",
  "TODINNO-TODINNITO": "CAJA",
  "TODINNITO-85": "CAJA",
  "PASQUALINO-800": "BOLSA",
  "TODINNO-900-BOLSA-TODINNITO": "BOLSA",
  "TODINNO-CHOCOTINNO-450": "CAJA",
  "MINI-COSTA-MINIONS-80": "CAJA",
  "MINI-COSTA-JURASSIC-80": "CAJA",
  "TODINNO-LATA-900": "LATA",
  "TODINNITO-CHOCOTINNO-450": "CAJA",
  "TODINNITO-BOLSA": "BOLSA",
};
type PlanchaLine = {
  id: string;
  sku: string;
  units: string;
  unitPrice: string;
  presentation: "CAJA" | "LATA" | "BOLSA";
};
function newPlanchaLine(index = 0): PlanchaLine {
  return {
    id: appRandomId(),
    sku: UNIT_SALE_PRODUCTS[index]?.sku || UNIT_SALE_PRODUCTS[0].sku,
    units: "",
    unitPrice: "",
    presentation: "BOLSA",
  };
}

type Attendance = {
  id: string;
  promoterId: string;
  promoterDni?: string;
  promoterRole?: Role;
  promoterRoleLabel?: string;
  clientId: string;
  marketId: string;
  type: "ENTRADA" | "SALIDA";
  photo: string;
  date: string;
  status: SyncStatus;
};
type SessionClosure = {
  id: string;
  promoterId: string;
  promoterRole?: Role;
  promoterRoleLabel?: string;
  marketId: string;
  clientId?: string;
  tastingUsed: number;
  tasting900g?: number;
  tasting85g?: number;
  leads: number;
  automatic?: boolean;
  closureType?: "MANUAL" | "AUTOMATICO";
  evidence?: string;
  date: string;
  status: SyncStatus;
};
// Productos de canje: vienen del módulo Dinámicas (se pueden crear nuevos).
type RedemptionItemId = string;
type CanjeProductId =
  | "CANJE_AVENA_2"
  | "CANJE_AVENA_1"
  | "CANJE_AVENA_3_SPAGHETTI_1"
  | "CANJE_AVENA_12_SPAGHETTI_3"
  | "CANJE_AVENA_24_SPAGHETTI_10"
  | "CANJE_AVENA_24_SPAGHETTI_10_MANDIL_1"
  | "CANJE_AVENA_144_SPAGHETTI_100_MANDIL_4"
  | "CANJE_AVENA_24_SPAGHETTI_10_BATEA_1"
  | "CANJE_AVENA_144_SPAGHETTI_100_BATEA_4"
  | "CANJE_AVENA_30_SPAGHETTI_10"
  | "CANJE_AVENA_144_SPAGHETTI_100";
type DegustacionProductId = "PANETON" | "PANETON_900G" | "PANETON_85G";
type RedemptionStock = Record<RedemptionItemId, number>;
type WarehouseStock = Record<"PANETON_900G" | "PANETON_85G" | RedemptionItemId, number>;
type Warehouse = { id:string; name:string; region:string; department:string; province:string; district:string; status:Status; marketIds:string[]; stock:Partial<WarehouseStock>; updatedAt:string; exceptionalCanje?: boolean };
type WarehouseTransfer = {
  id: string;
  sourceWarehouseId: string;
  sourceWarehouseName?: string;
  destinationWarehouseId: string;
  destinationWarehouseName?: string;
  items: Partial<WarehouseStock>;
  note?: string;
  status: "ACTIVO" | "ANULADO";
  actorId?: string;
  date: string;
  createdAt?: string;
  updatedAt?: string;
};

type MarketInventory = {
  marketId: string;
  tastingStock: number;
  redemptionStock: RedemptionStock;
  updatedAt: string;
  exchangeStock?: number;
};
type InventoryMovementKind =
  "CANJE" | "DEGUSTACION" | "AJUSTE_DEGUSTACION" | "AJUSTE_CANJES";
type InventoryMovement = {
  id: string;
  marketId: string;
  kind: InventoryMovementKind;
  itemId?: RedemptionItemId;
  canjeProductId?: CanjeProductId;
  canjeProductLabel?: string;
  canjeComponents?: Partial<RedemptionStock>;
  degustacionProductId?: DegustacionProductId;
  degustacionProductLabel?: string;
  quantity: number;
  actorId: string;
  actorName: string;
  promoterId?: string;
  date: string;
  status: SyncStatus;
};
type AdminCanje = InventoryMovement & {
  source: "movement" | "sale";
  canjeId: string;
  sale?: Sale;
};
type AdminDegustacion = InventoryMovement & {
  source: "movement";
  degustacionId: string;
};
type Toast = { message: string; error?: boolean };
type CloudSnapshot = {
  markets: Market[];
  users: AppUser[];
  clients: Client[];
  sales: Sale[];
  attendance: Attendance[];
  inventory: MarketInventory[];
  movements: InventoryMovement[];
  assignments: PromoterAssignment[];
  closures: SessionClosure[];
  productPrices: ProductPrice[];
  categories: Category[];
};

const LOCAL_WAREHOUSE_DEMO = import.meta.env.DEV && window.location.hostname === "localhost";
const APP_STORAGE_READ = "/api/app-storage";
const APP_STORAGE_SYNC = "/api/app-storage/sync";
const APP_STORAGE_VERIFY_IDS = "/api/app-storage/verify-ids";
const APP_STORAGE_RECORD_PHOTO = "/api/app-storage/records/photo";

// Pase de sesión: se recibe al iniciar sesión y viaja solo en cada petición a la
// API (encabezado Authorization). El usuario no vuelve a escribir su clave; el
// servidor lo renueva mientras la app se use.
const SESSION_TOKEN_KEY = "bt-session-token";
// El pase también vive en memoria: si el almacenamiento del navegador está lleno
// (analistas con miles de registros guardados), no se puede escribir y cada
// petición viajaría sin pase ("Tu sesión venció").
let memorySessionToken = "";
function readSessionToken() {
  return memorySessionToken || safeStorageGet(SESSION_TOKEN_KEY) || "";
}
function writeSessionToken(token: string) {
  memorySessionToken = token;
  if (token) safeStorageSet(SESSION_TOKEN_KEY, token);
  else safeStorageRemove(SESSION_TOKEN_KEY);
}
function installSessionFetch() {
  if (typeof window === "undefined") return;
  const marker = window as unknown as { __btSessionFetch?: boolean };
  if (marker.__btSessionFetch) return;
  marker.__btSessionFetch = true;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let isApi = false;
    try {
      const parsed = new URL(url, window.location.origin);
      isApi = parsed.origin === window.location.origin && parsed.pathname.startsWith("/api/");
    } catch {
      isApi = false;
    }
    if (!isApi) return nativeFetch(input, init);
    const token = readSessionToken();
    let nextInit = init;
    if (token) {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
      nextInit = { ...init, headers };
    }
    const response = await nativeFetch(input, nextInit);
    const renewed = response.headers.get("X-Session-Token");
    if (renewed) writeSessionToken(renewed);
    if (response.status === 401 && !url.includes("/app-storage/login")) {
      const code = await response
        .clone()
        .json()
        .then((payload: { code?: string }) => payload?.code)
        .catch(() => undefined);
      if (code === "SESSION_REQUIRED" || code === "SESSION_INVALID")
        window.dispatchEvent(new CustomEvent("bt-session-expired"));
    }
    return response;
  };
}
installSessionFetch();

// Ingreso sin señal sin guardar la clave: se guarda una huella irreversible
// (PBKDF2-SHA256 con sal aleatoria) de quien ya ingresó con señal en este
// dispositivo. Al ingresar sin señal se compara la huella de lo que se escribe.
const OFFLINE_VERIFIERS_KEY = "bt-offline-verifiers";
const OFFLINE_VERIFIER_ITERATIONS = 150_000;
type OfflineVerifier = { salt: string; hash: string; iterations: number; user: AppUser };
// Clave tecleada en un ingreso sin señal: solo en memoria, para obtener el pase
// al recuperar la conexión. Nunca se escribe en el almacenamiento.
let offlineCredential: { dni: string; password: string } | null = null;
function setOfflineCredential(value: { dni: string; password: string } | null) {
  offlineCredential = value;
}
function readOfflineCredential(dni: string) {
  return offlineCredential?.dni === dni ? offlineCredential.password : "";
}
function bytesToBase64(bytes: Uint8Array) {
  let text = "";
  bytes.forEach((byte) => {
    text += String.fromCharCode(byte);
  });
  return btoa(text);
}
async function derivePasswordHash(password: string, saltBase64: string, iterations: number) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const salt = Uint8Array.from(atob(saltBase64), (char) => char.charCodeAt(0));
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return bytesToBase64(new Uint8Array(bits));
}
function offlineVerifiers() {
  return readStore<Record<string, OfflineVerifier>>(OFFLINE_VERIFIERS_KEY, {});
}
function hasOfflineVerifier(dni: string) {
  return Boolean(offlineVerifiers()[dni]);
}
/** Guarda la huella tras un ingreso confirmado. Devuelve false si el navegador no
 * permite calcularla (entonces se conserva el comportamiento anterior). */
async function rememberOfflineLogin(user: AppUser, password: string) {
  try {
    if (!globalThis.crypto?.subtle || !user.dni || !password) return false;
    const salt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await derivePasswordHash(password, salt, OFFLINE_VERIFIER_ITERATIONS);
    const { password: _password, ...publicUser } = user;
    writeStore(OFFLINE_VERIFIERS_KEY, {
      ...offlineVerifiers(),
      [user.dni]: { salt, hash, iterations: OFFLINE_VERIFIER_ITERATIONS, user: publicUser },
    });
    return true;
  } catch {
    return false;
  }
}
async function verifyOfflineLogin(dni: string, password: string) {
  const verifier = offlineVerifiers()[dni];
  if (!verifier || !globalThis.crypto?.subtle) return null;
  try {
    const hash = await derivePasswordHash(password, verifier.salt, verifier.iterations);
    return hash === verifier.hash ? verifier.user : null;
  } catch {
    return null;
  }
}
/** Borra la clave en texto plano de quien ya tiene huella y pase. Solo toca a
 * esa persona: claves de usuarios importados que aún no se suben no se tocan. */
function removeStoredPassword(dni: string) {
  if (!hasOfflineVerifier(dni) || !readSessionToken()) return false;
  const session = readStore<AppUser | null>("bt-session", null);
  if (session?.dni === dni && session.password) {
    const { password: _password, ...rest } = session;
    writeStore("bt-session", rest);
  }
  const users = readStore<AppUser[]>("bt-users", []);
  if (users.some((item) => item.dni === dni && item.password)) {
    writeStore(
      "bt-users",
      users.map((item) => {
        if (item.dni !== dni) return item;
        const { password: _password, ...rest } = item;
        return rest;
      }),
    );
  }
  return true;
}
const APP_STORAGE_ASSIGNMENTS = "/api/app-storage/assignments";
const APP_STORAGE_LOGIN = "/api/app-storage/login";
const APP_STORAGE_ADMIN = "/api/app-storage/admin";
// Refresco del catálogo tras guardar en el panel: se agrupa para que varios
// guardados seguidos generen una sola descarga (antes, una por cada guardado).
let catalogRefreshTimer: number | undefined;
function upsertById<T>(list: T[], record: T, key: (item: T) => string) {
  const id = key(record);
  return list.some((item) => key(item) === id)
    ? list.map((item) => (key(item) === id ? { ...item, ...record } : item))
    : [...list, record];
}
const EVIDENCE_PHOTO_UPLOAD = "/api/evidence-photos";
const PRODUCT_PRICES_STORE_KEY = "bt-product-prices";
const CATEGORIES_STORE_KEY = "bt-client-categories";
const DEFAULT_CAMPAIGN_TASTING_STOCK = 50;
const DEFAULT_CAMPAIGN_REDEMPTION_STOCK = 0;
const DEFAULT_CAMPAIGN_REDEMPTION_STOCK_BY_ITEM: RedemptionStock = {
  AVENA: 120,
  BATEA: 50,
  MANDIL: 50,
  SPAGHETTI: 100,
  LECHE: 0,
  TODINNITO_CANJE: 0,
  GORRO: 0,
  POLO: 0,
  CHALECO: 0,
};
const LOW_STOCK_THRESHOLD_RATIO = 0.2;
const MAX_DAILY_ATTENDANCE_BY_TYPE = 3;
const DEFAULT_STOCK_SEED_KEY = "bt-inventory-defaults-v1";
const redemptionItems: { id: RedemptionItemId; label: string }[] = DEFAULT_CANJE_ITEMS.map((item) => ({ id: item.id, label: item.name }));
// Catálogo guardado de la última conexión (para usar la app sin señal).
try {
  const cached = localStorage.getItem(CANJE_CATALOG_STORAGE_KEY);
  if (cached) applyCanjeCatalog(JSON.parse(cached));
} catch {
  /* catálogo guardado dañado: se usa el de fábrica */
}
/** Productos de canje que usan las dinámicas activas que se pueden elegir en este lugar (null = todas las zonas). */
function redemptionItemIdsForLocation(location: LocationLike | null | undefined, onlyAllZones = false): Set<RedemptionItemId> {
  const ids = new Set<RedemptionItemId>();
  for (const program of canjePrograms()) {
    if (program.status !== "ACTIVO" || program.noCanje) continue;
    if (onlyAllZones ? program.zones.mode !== "ALL" : !programAllowedInLocation(program, location, null)) continue;
    for (const id of programConfigItemIds(programConfigOf(program.id))) ids.add(id);
  }
  return ids;
}
/** Productos de canje de todas las zonas (Avena, Batea, Mandil, Spaghetti…). */
function baseRedemptionItemIds(): RedemptionItemId[] {
  const ids = redemptionItemIdsForLocation(null, true);
  return redemptionItems.filter((item) => ids.has(item.id)).map((item) => item.id);
}
/** Campos de stock de un almacén: Panetones + productos de canje de las dinámicas que aplican ahí. */
function warehouseStockItems(warehouse: { name?: string; department?: string; province?: string; district?: string; stock?: Partial<Record<string, number>> } | null | undefined): [keyof WarehouseStock, string][] {
  return [
    ["PANETON_900G", "Panetón 900 g"],
    ["PANETON_85G", "Panetón 85 g"],
    ...redemptionItemsForWarehouse(warehouse).map((item) => [item.id, item.label] as [keyof WarehouseStock, string]),
  ];
}
/** Productos de canje que se muestran para un almacén: los de sus dinámicas (o los que ya tengan saldo). */
function redemptionItemsForWarehouse(warehouse: { name?: string; department?: string; province?: string; district?: string; stock?: Partial<Record<string, number>> } | null | undefined) {
  const ids = redemptionItemIdsForLocation(warehouse || null, !warehouse);
  for (const item of redemptionItems) if ((Number(warehouse?.stock?.[item.id]) || 0) > 0) ids.add(item.id);
  return redemptionItems.filter((item) => ids.has(item.id));
}
const canjeProducts: {
  id: CanjeProductId;
  label: string;
  components: Partial<RedemptionStock>;
}[] = [
  {
    id: "CANJE_AVENA_2",
    label: "2 UN AVENA CLÁSICA",
    components: { AVENA: 2 },
  },
  {
    id: "CANJE_AVENA_1",
    label: "1 UN AVENA CLÁSICA",
    components: { AVENA: 1 },
  },
  {
    id: "CANJE_AVENA_3_SPAGHETTI_1",
    label: "3 UN AVENA CLASICA + 1 UN SPAGUETTI",
    components: { AVENA: 3, SPAGHETTI: 1 },
  },
  {
    id: "CANJE_AVENA_12_SPAGHETTI_3",
    label: "12 UN AVENA CLÁSICA + 3 UN SPAGUETTI",
    components: { AVENA: 12, SPAGHETTI: 3 },
  },
  {
    id: "CANJE_AVENA_24_SPAGHETTI_10",
    label: "24 UN AVENA CLÁSICA + 10 UN SPAGUETTI",
    components: { AVENA: 24, SPAGHETTI: 10 },
  },
  {
    id: "CANJE_AVENA_24_SPAGHETTI_10_MANDIL_1",
    label: "24 UN AVENA CLÁSICA + 10 UN SPAGUETTI + 1 UN MANDIL",
    components: { AVENA: 24, SPAGHETTI: 10, MANDIL: 1 },
  },
  {
    id: "CANJE_AVENA_144_SPAGHETTI_100_MANDIL_4",
    label: "144 UN AVENA CLÁSICA + 100 UN SPAGUETTI + 4 MANDILES",
    components: { AVENA: 144, SPAGHETTI: 100, MANDIL: 4 },
  },
  {
    id: "CANJE_AVENA_24_SPAGHETTI_10_BATEA_1",
    label: "24 UN AVENA CLÁSICA + 10 UN SPAGUETTI + 1 UN BATEAS",
    components: { AVENA: 24, SPAGHETTI: 10, BATEA: 1 },
  },
  {
    id: "CANJE_AVENA_144_SPAGHETTI_100_BATEA_4",
    label: "144 UN AVENA CLÁSICA + 100 UN SPAGUETTI + 4 BATEAS",
    components: { AVENA: 144, SPAGHETTI: 100, BATEA: 4 },
  },
  {
    id: "CANJE_AVENA_30_SPAGHETTI_10",
    label: "30 UN AVENA CLÁSICA + 10 UN SPAGUETTI",
    components: { AVENA: 30, SPAGHETTI: 10 },
  },
  {
    id: "CANJE_AVENA_144_SPAGHETTI_100",
    label: "144 UN AVENA CLÁSICA + 100 UN SPAGUETTI",
    components: { AVENA: 144, SPAGHETTI: 100 },
  },
];
const commonCanjeProductIds: CanjeProductId[] = [
  "CANJE_AVENA_2",
  "CANJE_AVENA_1",
  "CANJE_AVENA_3_SPAGHETTI_1",
  "CANJE_AVENA_12_SPAGHETTI_3",
];
const mandilCanjeProductIds: CanjeProductId[] = [
  ...commonCanjeProductIds,
  "CANJE_AVENA_24_SPAGHETTI_10_MANDIL_1",
  "CANJE_AVENA_144_SPAGHETTI_100_MANDIL_4",
];
const bateaCanjeProductIds: CanjeProductId[] = [
  ...commonCanjeProductIds,
  "CANJE_AVENA_24_SPAGHETTI_10_BATEA_1",
  "CANJE_AVENA_144_SPAGHETTI_100_BATEA_4",
];
const noAccessoryCanjeProductIds: CanjeProductId[] = [
  ...commonCanjeProductIds,
  "CANJE_AVENA_30_SPAGHETTI_10",
  "CANJE_AVENA_144_SPAGHETTI_100",
];
function activeCanjeProducts(date = new Date(), stock?: RedemptionStock) {
  const month = date.getMonth() + 1;
  const accessoriesExhausted = Boolean(
    stock && stock.MANDIL <= 0 && stock.BATEA <= 0,
  );
  let ids: CanjeProductId[] = [];
  if (month === 9 || month === 10)
    ids = accessoriesExhausted
      ? noAccessoryCanjeProductIds
      : mandilCanjeProductIds;
  else if (month === 11)
    ids = accessoriesExhausted
      ? noAccessoryCanjeProductIds
      : bateaCanjeProductIds;
  else if (month === 12) ids = noAccessoryCanjeProductIds;
  return ids
    .map((id) => canjeProducts.find((product) => product.id === id))
    .filter(Boolean) as typeof canjeProducts;
}
const degustacionProducts: { id: DegustacionProductId; label: string }[] = [
  { id: "PANETON", label: "Panetón" },
];
function emptyRedemptionStock(): RedemptionStock {
  return { ...DEFAULT_CAMPAIGN_REDEMPTION_STOCK_BY_ITEM };
}
function zeroRedemptionStock(): RedemptionStock {
  return redemptionItems.reduce(
    (result, item) => ({ ...result, [item.id]: 0 }),
    {} as RedemptionStock,
  );
}
function userRedemptionStock(user: AppUser): RedemptionStock {
  const source = user.redemptionStock || emptyRedemptionStock();
  return redemptionItems.reduce(
    (result, item) => ({
      ...result,
      [item.id]: Math.max(0, Math.floor(Number(source[item.id]) || 0)),
    }),
    {} as RedemptionStock,
  );
}
function userTastingStock(user: AppUser) {
  return Math.max(0, Math.floor(Number(user.tastingStock) || 0));
}
function withUserStock(
  user: AppUser,
  tastingStock: number,
  redemptionStock: RedemptionStock,
): AppUser {
  return {
    ...user,
    tastingStock: Math.max(0, Math.floor(Number(tastingStock) || 0)),
    redemptionStock: userRedemptionStock({ ...user, redemptionStock }),
  };
}
function emptyInventory(marketId: string): MarketInventory {
  return {
    marketId,
    tastingStock: DEFAULT_CAMPAIGN_TASTING_STOCK,
    redemptionStock: emptyRedemptionStock(),
    updatedAt: new Date().toISOString(),
  };
}
function normalizeInventory(stored: MarketInventory[]) {
  const byMarket = new Map(stored.map((item) => [item.marketId, item]));
  return Array.from(byMarket.values()).map((existing) => {
    const legacyStock = Math.max(
      0,
      Math.floor(Number(existing.exchangeStock) || 0),
    );
    const source = existing.redemptionStock || emptyRedemptionStock();
    const redemptionStock = redemptionItems.reduce(
      (result, item) => ({
        ...result,
        [item.id]: Math.max(0, Math.floor(Number(source[item.id]) || 0)),
      }),
      {} as RedemptionStock,
    );
    return {
      ...existing,
      tastingStock: Math.max(0, Math.floor(Number(existing.tastingStock) || 0)),
      redemptionStock,
      exchangeStock: legacyStock,
      updatedAt: existing.updatedAt || new Date().toISOString(),
    };
  });
}
const products = [
  {
    sku: "801177",
    brand: "TODINNO",
    name: "Panetón Todinno 900 g + Todinnito 85 g",
    weightKg: 0.9,
  },
  { sku: "801200", brand: "COSTA", name: "Panetón Costa 800 g", weightKg: 0.8 },
  {
    sku: "800891",
    brand: "PASQUALINO",
    name: "Pasqualino 800 g",
    weightKg: 0.8,
  },
  {
    sku: "801201",
    brand: "COSTA",
    name: "Mini Costa Minions 80 g",
    weightKg: 0.08,
  },
  {
    sku: "801384",
    brand: "COSTA",
    name: "Mini Costa Jurassic 80 g",
    weightKg: 0.08,
  },
  { sku: "800659", brand: "TODINNO", name: "Todinnito 85 g", weightKg: 0.085 },
];
const planchaProducts = {
  TODINNO: products[0],
  COSTA: products[1],
  PASQUALINO: products[2],
};
function normalizedProducts(
  productPrices: ProductPrice[],
): Array<
  ProductPrice & {
    brand: string;
    name: string;
    weightKg: number;
    saleModes: SaleMode[];
    status: Status;
  }
> {
  if (!productPrices.length)
    return UNIT_SALE_PRODUCTS.map((product) => ({
      sku: product.sku,
      product: product.label,
      brand: product.brand,
      name: product.label,
      weightKg: product.weightKg,
      presentation: DEFAULT_PRODUCT_PRESENTATION_BY_SKU[product.sku] || "BOLSA",
      unitMeasure: 1,
      saleModes: ["UNIDADES", "PLANCHAS"] as SaleMode[],
      unitsPerPlancha: PLANCHA_UNITS_BY_SKU[product.sku] || 6,
      unitsPerPackage: 1,
      unitPrice: 0,
      totalPrice: 0,
      status: "ACTIVO" as Status,
      updatedAt: "",
    }));
  return productPrices.map((item) => {
    const fallback = UNIT_SALE_PRODUCTS.find((product) => product.sku === item.sku);
    return {
      ...item,
      brand: item.brand || fallback?.brand || item.product,
      name: item.product,
      weightKg: Number(item.weightKg ?? fallback?.weightKg ?? 0),
      saleModes: item.saleModes?.length
        ? item.saleModes
        : (["UNIDADES", "PLANCHAS"] as SaleMode[]),
      presentation:
        item.presentation ||
        DEFAULT_PRODUCT_PRESENTATION_BY_SKU[item.sku] ||
        ("BOLSA" as const),
      unitMeasure: Math.max(1, Math.floor(Number(item.unitMeasure) || 1)),
      // Los minis siempre van de 48 und por plancha, diga lo que diga el catálogo.
      unitsPerPlancha: isMiniHalfPlanchaProduct(item.sku, item.product)
        ? MINI_UNITS_PER_PLANCHA
        : Math.max(1, Math.floor(Number(item.unitsPerPlancha) || PLANCHA_UNITS_BY_SKU[item.sku] || 6)),
      status: item.status || ("ACTIVO" as Status),
    };
  });
}

function safeStorageGet(key: string) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeStorageSet(key: string, value: string) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
function safeStorageRemove(key: string) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
function readStore<T>(key: string, fallback: T): T {
  try {
    const value = safeStorageGet(key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeStore(key: string, value: unknown) {
  try {
    return safeStorageSet(key, JSON.stringify(value));
  } catch {
    return false;
  }
}
/**
 * Ventas/marcaciones que el servidor rechazó por una regla de negocio (p. ej. stock insuficiente en el
 * almacén). Se guarda el motivo para mostrárselo al promotor y para no reenviarlas solas cada pocos
 * segundos: solo se reintentan con "Sincronizar ahora" (por si ya se cargó stock).
 */
const SYNC_REJECTIONS_KEY = "bt-sync-rejections";
const SYNC_REJECTIONS_EVENT = "bt-sync-rejections-changed";
type SyncRejection = { message: string; at: string };
function readSyncRejections(): Record<string, SyncRejection> {
  const value = readStore<Record<string, SyncRejection>>(SYNC_REJECTIONS_KEY, {});
  return value && typeof value === "object" ? value : {};
}
function setSyncRejection(id: string, message: string | null) {
  const current = readSyncRejections();
  if (message) current[id] = { message, at: new Date().toISOString() };
  else if (current[id]) delete current[id];
  else return;
  writeStore(SYNC_REJECTIONS_KEY, current);
  window.dispatchEvent(new Event(SYNC_REJECTIONS_EVENT));
}
function useSyncRejections() {
  const [rejections, setRejections] = useState(readSyncRejections);
  useEffect(() => {
    const refresh = () => setRejections(readSyncRejections());
    window.addEventListener(SYNC_REJECTIONS_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(SYNC_REJECTIONS_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  return rejections;
}
/** Error del servidor que no se resuelve reintentando (HTTP 409 · SYNC_REJECTED). */
class SyncRejectedClientError extends Error {}

function assignmentMatchesUser(assignment: PromoterAssignment, user: AppUser) {
  return (
    assignment.promoterId === user.id ||
    Boolean(assignment.promoterDni && assignment.promoterDni === user.dni)
  );
}
function mergeAssignments(
  current: PromoterAssignment[],
  incoming: PromoterAssignment[],
) {
  const next = new Map(
    current.map((item) => [item.promoterDni || item.promoterId, item]),
  );
  incoming.forEach((item) => {
    const key = item.promoterDni || item.promoterId;
    const previous = next.get(key);
    if (
      !previous ||
      !previous.updatedAt ||
      !item.updatedAt ||
      item.updatedAt >= previous.updatedAt
    )
      next.set(key, item);
  });
  return Array.from(next.values());
}
function saleFreshness(sale: Sale) {
  return sale.updatedAt || sale.date || "";
}
function mergeSales(local: Sale[], incoming: Sale[]) {
  const next = new Map(incoming.map((sale) => [sale.id, sale]));
  const rescueCutoff = Date.now() - 48 * 60 * 60 * 1000;
  local.forEach((localSale) => {
    const cloudSale = next.get(localSale.id);
    if (!cloudSale) {
      const saleTime = new Date(localSale.updatedAt || localSale.date).getTime();
      if (
        localSale.status === "PENDIENTE" ||
        (Number.isFinite(saleTime) && saleTime >= rescueCutoff)
      )
        next.set(localSale.id, {
          ...localSale,
          status: "PENDIENTE",
        });
      return;
    }
    if (saleFreshness(localSale) > saleFreshness(cloudSale))
      next.set(localSale.id, localSale);
  });
  return Array.from(next.values()).sort((a, b) => {
    const byDate = new Date(b.date).getTime() - new Date(a.date).getTime();
    return (
      byDate ||
      saleFreshness(b).localeCompare(saleFreshness(a)) ||
      b.id.localeCompare(a.id)
    );
  });
}
function attendanceFreshness(item: Attendance) {
  return item.date || "";
}
function mergeAttendance(local: Attendance[], incoming: Attendance[]) {
  const next = new Map(incoming.map((item) => [item.id, item]));
  local.forEach((localItem) => {
    const cloudItem = next.get(localItem.id);
    if (!cloudItem) {
      // Solo rescatar marcaciones genuinamente pendientes. Una marcación
      // sincronizada ausente del servidor puede haber sido eliminada por Admin.
      if (localItem.status === "PENDIENTE")
        next.set(localItem.id, localItem);
      return;
    }
    // PostgreSQL es la fuente de verdad para registros ya sincronizados.
    if (localItem.status === "PENDIENTE" &&
        attendanceFreshness(localItem) > attendanceFreshness(cloudItem))
      next.set(localItem.id, localItem);
  });
  return sortNewestByDate(Array.from(next.values()));
}
function movementFreshness(item: InventoryMovement) {
  return item.date || "";
}
function mergeMovements(
  local: InventoryMovement[],
  incoming: InventoryMovement[],
) {
  const next = new Map(incoming.map((item) => [item.id, item]));
  local.forEach((localItem) => {
    const cloudItem = next.get(localItem.id);
    if (!cloudItem) {
      if (localItem.status === "PENDIENTE") next.set(localItem.id, localItem);
      return;
    }
    if (movementFreshness(localItem) > movementFreshness(cloudItem))
      next.set(localItem.id, localItem);
  });
  return Array.from(next.values()).sort(
    (first, second) =>
      second.date.localeCompare(first.date) ||
      second.id.localeCompare(first.id),
  );
}
/**
 * Aplica una respuesta del feed de cambios operativos (/operational-changes).
 * - Incremental: el servidor envía SOLO lo que cambió desde el cursor. Se
 *   actualiza por ID y solo se quita lo que el servidor reporta como eliminado.
 *   Antes se trataba como la lista completa: se borraban de la vista las
 *   marcaciones y movimientos que no venían, y las ventas sincronizadas de las
 *   últimas 48 h se marcaban "PENDIENTE" y se reenviaban cada 30 s.
 * - Reconciliación (lista completa): manda el servidor; se conservan solo los
 *   registros locales que aún no se han enviado.
 * Nunca convierte en "PENDIENTE" un registro ya sincronizado.
 */
function applyOperationalFeed<T extends { id: string; status?: string }>(
  current: T[],
  incoming: T[],
  removed: Set<string>,
  full: boolean,
  freshness: (item: T) => string,
  sort: (items: T[]) => T[],
) {
  const isLocalPending = (item: T) => Boolean(item.status) && item.status !== "SINCRONIZADA";
  const currentById = new Map(current.map((item) => [item.id, item]));
  // Sin cambios (lo normal en cada consulta): se devuelve la misma lista, sin reordenar ni
  // comparar miles de registros completos.
  if (!full) {
    const changed =
      [...removed].some((id) => currentById.has(id)) ||
      incoming.some((cloudItem) => {
        const localItem = currentById.get(cloudItem.id);
        return !localItem || JSON.stringify(localItem) !== JSON.stringify(cloudItem);
      });
    if (!changed) return current;
  }
  const next = new Map<string, T>();
  current.forEach((item) => {
    if (!full || isLocalPending(item)) next.set(item.id, item);
  });
  incoming.forEach((cloudItem) => {
    const localItem = currentById.get(cloudItem.id);
    // Una edición local aún no enviada y más reciente no se pisa.
    if (localItem && isLocalPending(localItem) && freshness(localItem) > freshness(cloudItem)) {
      next.set(cloudItem.id, localItem);
      return;
    }
    next.set(cloudItem.id, cloudItem);
  });
  removed.forEach((id) => next.delete(id));
  return sort(Array.from(next.values()));
}
const sortSalesNewest = (items: Sale[]) =>
  [...items].sort((a, b) => {
    const byDate = new Date(b.date).getTime() - new Date(a.date).getTime();
    return byDate || saleFreshness(b).localeCompare(saleFreshness(a)) || b.id.localeCompare(a.id);
  });
function cloudSnapshotFromStores(): CloudSnapshot {
  const users = readStore<AppUser[]>("bt-users", []).map(
    ({ password: _password, ...user }) => user,
  );
  return {
    markets: readStore<Market[]>("bt-markets", []),
    users,
    clients: readStore<Client[]>("bt-clients", []),
    sales: readStore<Sale[]>("bt-sales", []),
    attendance: readStore<Attendance[]>("bt-attendance", []),
    inventory: readStore<MarketInventory[]>("bt-inventory", []),
    movements: readStore<InventoryMovement[]>("bt-inventory-movements", []),
    assignments: readStore<PromoterAssignment[]>("bt-promoter-assignments", []),
    closures: readStore<SessionClosure[]>("bt-session-closures", []),
    productPrices: readStore<ProductPrice[]>(PRODUCT_PRICES_STORE_KEY, []),
    categories: readStore<Category[]>(CATEGORIES_STORE_KEY, []),
  };
}
type PendingPhotoUpload = {
  id: string;
  entityType: "sale" | "attendance";
  entityId: string;
  field: "receiptPhoto" | "exchangePhoto" | "photo";
  clientName?: string;
  marketName?: string;
  recordType?: string;
  fileName: string;
  mimeType: string;
  blob: Blob;
};
// URLs de fotos de la cola que deben quedar enlazadas en PostgreSQL aunque el
// registro ya se haya sincronizado sin ellas. Se guardan en el dispositivo hasta
// que el servidor confirma, así no se pierden si no hay señal.
const PHOTO_LINK_STORE_KEY = "bt-pending-photo-links";
type PendingPhotoLink = Pick<PendingPhotoUpload, "entityType" | "entityId" | "field"> & {
  url: string;
};
function queuePhotoLink(link: PendingPhotoLink) {
  const current = readStore<PendingPhotoLink[]>(PHOTO_LINK_STORE_KEY, []).filter(
    (item) =>
      !(item.entityType === link.entityType &&
        item.entityId === link.entityId &&
        item.field === link.field),
  );
  writeStore(PHOTO_LINK_STORE_KEY, [...current, link]);
}
async function flushPhotoLinks() {
  const pending = readStore<PendingPhotoLink[]>(PHOTO_LINK_STORE_KEY, []);
  if (!pending.length || !navigator.onLine) return;
  const done = new Set<PendingPhotoLink>();
  for (const link of pending) {
    try {
      const response = await fetch(APP_STORAGE_RECORD_PHOTO, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(link),
      });
      // 200: guardada o el registro ya tenía foto. 404: el registro aún no está
      // en el servidor; la URL ya va en el registro local y viaja con su sync.
      // 400: datos inválidos que no mejorarán con reintentos.
      if (response.ok || response.status === 404 || response.status === 400) done.add(link);
      else break;
    } catch {
      break;
    }
  }
  if (!done.size) return;
  const remaining = readStore<PendingPhotoLink[]>(PHOTO_LINK_STORE_KEY, []).filter(
    (item) =>
      ![...done].some(
        (sent) =>
          sent.entityType === item.entityType &&
          sent.entityId === item.entityId &&
          sent.field === item.field &&
          sent.url === item.url,
      ),
  );
  writeStore(PHOTO_LINK_STORE_KEY, remaining);
}
const PHOTO_QUEUE_DB = "below-trade-photo-queue";
const PHOTO_QUEUE_STORE = "uploads";
function openPhotoQueue() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(PHOTO_QUEUE_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(PHOTO_QUEUE_STORE))
        request.result.createObjectStore(PHOTO_QUEUE_STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
type PhotoUploadContext = Pick<
  PendingPhotoUpload,
  "clientName" | "marketName" | "recordType"
>;
async function compressEvidencePhoto(file: File) {
  if (!file.type.startsWith("image/")) return file;
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () =>
        reject(new Error("No se pudo leer la fotografía"));
      element.src = objectUrl;
    });
    const maxSide = 1920;
    const scale = Math.min(
      1,
      maxSide / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return file;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    let quality = 0.84;
    let blob: Blob | null = null;
    do {
      blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", quality),
      );
      quality -= 0.08;
    } while (blob && blob.size > 1_200_000 && quality >= 0.6);
    if (!blob || blob.size >= file.size) return file;
    const name = (file.name || "evidencia").replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, {
      type: "image/jpeg",
      lastModified: Date.now(),
    });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
async function queuePhotoUpload(
  file: File,
  entityType: PendingPhotoUpload["entityType"],
  entityId: string,
  field: PendingPhotoUpload["field"],
  context: PhotoUploadContext,
) {
  const optimized = await compressEvidencePhoto(file);
  const database = await openPhotoQueue();
  const upload: PendingPhotoUpload = {
    id: `${entityType}:${entityId}:${field}`,
    entityType,
    entityId,
    field,
    ...context,
    fileName: optimized.name || `${field}.jpg`,
    mimeType: optimized.type || "image/jpeg",
    blob: optimized,
  };
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(PHOTO_QUEUE_STORE, "readwrite");
    transaction.objectStore(PHOTO_QUEUE_STORE).put(upload);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}
async function pendingPhotoUploads() {
  const database = await openPhotoQueue();
  const uploads = await new Promise<PendingPhotoUpload[]>((resolve, reject) => {
    const request = database
      .transaction(PHOTO_QUEUE_STORE, "readonly")
      .objectStore(PHOTO_QUEUE_STORE)
      .getAll();
    request.onsuccess = () => resolve(request.result as PendingPhotoUpload[]);
    request.onerror = () => reject(request.error);
  });
  database.close();
  return uploads;
}
async function removePhotoUpload(id: string) {
  const database = await openPhotoQueue();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(PHOTO_QUEUE_STORE, "readwrite");
    transaction.objectStore(PHOTO_QUEUE_STORE).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}
async function uploadPhoto(upload: PendingPhotoUpload) {
  const response = await fetch(EVIDENCE_PHOTO_UPLOAD, {
    method: "POST",
    headers: {
      "Content-Type": upload.mimeType,
      "X-File-Name": encodeURIComponent(upload.fileName),
      "X-Record-Id": upload.entityId,
      "X-Evidence-Type": upload.field,
      "X-Client-Name": encodeURIComponent(
        upload.clientName || "CLIENTE NO IDENTIFICADO",
      ),
      "X-Market-Name": encodeURIComponent(
        upload.marketName || "MERCADO NO IDENTIFICADO",
      ),
      "X-Record-Type": encodeURIComponent(
        upload.recordType ||
          (upload.entityType === "sale" ? "VENTA" : "ASISTENCIA"),
      ),
    },
    body: upload.blob,
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      message?: string;
    } | null;
    throw new Error(payload?.message || "No se pudo cargar la evidencia");
  }
  return response.json() as Promise<{ id: string; url: string }>;
}
async function uploadEvidenceFile(
  file: File,
  entityType: PendingPhotoUpload["entityType"],
  field: PendingPhotoUpload["field"],
  context: PhotoUploadContext,
) {
  const optimized = await compressEvidencePhoto(file);
  return uploadPhoto({
    id: `${entityType}:${appRandomId()}:${field}`,
    entityType,
    entityId: `${entityType}-${appRandomId()}`,
    field,
    ...context,
    fileName: optimized.name || `${field}.jpg`,
    mimeType: optimized.type || "image/jpeg",
    blob: optimized,
  });
}
const APP_DATA_KEYS = [
  "bt-session",
  "bt-markets",
  "bt-users",
  "bt-clients",
  "bt-sales",
  "bt-attendance",
  "bt-inventory",
  "bt-inventory-movements",
  "bt-session-closures",
  PRODUCT_PRICES_STORE_KEY,
  CATEGORIES_STORE_KEY,
  DEFAULT_STOCK_SEED_KEY,
];
const TEST_DATA_CLEARED_KEY = "bt-test-data-cleared-v1";
const CATALOG_DATA_CLEARED_KEY = "bt-operational-data-cleared-v2";
const CATALOG_REVISION_STORE_KEY = "bt-catalog-revision";
const USERS_CLEARED_KEY = "bt-users-cleared-v1";
function clearTestDataOnce() {
  if (
    
    safeStorageGet(TEST_DATA_CLEARED_KEY)
  )
    return;
  APP_DATA_KEYS.forEach((key) => safeStorageRemove(key));
  safeStorageSet(TEST_DATA_CLEARED_KEY, "true");
}
function clearCatalogDataOnce() {
  if (
    
    safeStorageGet(CATALOG_DATA_CLEARED_KEY)
  )
    return;
  safeStorageRemove("bt-markets");
  safeStorageRemove("bt-clients");
  safeStorageRemove("bt-sales");
  safeStorageRemove("bt-attendance");
  safeStorageRemove("bt-inventory");
  safeStorageRemove("bt-inventory-movements");
  safeStorageRemove("bt-promoter-assignments");
  safeStorageRemove("bt-session-closures");
  safeStorageRemove(DEFAULT_STOCK_SEED_KEY);
  safeStorageSet(CATALOG_DATA_CLEARED_KEY, "true");
}
function keepAnalystUsersOnce() {
  if (
    
    safeStorageGet(USERS_CLEARED_KEY)
  )
    return;
  const localUsers = readStore<AppUser[]>("bt-users", []);
  writeStore(
    "bt-users",
    localUsers.filter((user) => user.role === "ANALISTA"),
  );
  safeStorageSet(USERS_CLEARED_KEY, "true");
}
function csvValue(value: unknown) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}
function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const csv = [headers, ...rows]
    .map((row) => row.map(csvValue).join(";"))
    .join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
  );
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
}
function parseCsvLine(line: string) {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const character = line[i];
    if (character === '"' && line[i + 1] === '"') {
      current += '"';
      i += 1;
    } else if (character === '"') quoted = !quoted;
    else if (character === "," && !quoted) {
      values.push(current);
      current = "";
    } else current += character;
  }
  values.push(current);
  return values;
}
function parseCsvText(text: string) {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || "";
  const delimiter =
    (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length
      ? ";"
      : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const character = text[i];
    if (character === '"' && text[i + 1] === '"') {
      current += '"';
      i += 1;
    } else if (character === '"') quoted = !quoted;
    else if (character === delimiter && !quoted) {
      row.push(current.trim());
      current = "";
    } else if (character === "\n" && !quoted) {
      row.push(current.trim().replace(/\r$/, ""));
      current = "";
      if (row.some((value) => value)) rows.push(row);
      row = [];
    } else current += character;
  }
  if (current || row.length) {
    row.push(current.trim().replace(/\r$/, ""));
    if (row.some((value) => value)) rows.push(row);
  }
  return rows;
}
function parseCsvRecords(text: string) {
  const rows = parseCsvText(text);
  if (rows.length < 2)
    throw new Error("El CSV debe tener encabezados y al menos una fila");
  const headers = rows[0].map(normalizeCsvHeader);
  return rows
    .slice(1)
    .map((row) =>
      Object.fromEntries(
        headers.map((header, index) => [header, (row[index] || "").trim()]),
      ),
    );
}
async function parseXlsxRecords(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("El archivo Excel no tiene un formato .xlsx válido.");
  const entries = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8");
  const files = new Map<string, Uint8Array>();
  for (let n = 0; n < entries; n += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.slice(offset + 46, offset + 46 + nameLength));
    if (name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(name)) {
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = bytes.slice(start, start + compressedSize);
      if (method === 0) files.set(name, compressed);
      else if (method === 8) {
        const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        files.set(name, new Uint8Array(await new Response(stream).arrayBuffer()));
      } else throw new Error("El Excel usa una compresión no compatible.");
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  const sharedXml = files.get("xl/sharedStrings.xml");
  const parser = new DOMParser();
  const shared = sharedXml
    ? Array.from(parser.parseFromString(decoder.decode(sharedXml), "application/xml").getElementsByTagName("si"))
        .map((node) => Array.from(node.getElementsByTagName("t")).map((t) => t.textContent || "").join(""))
    : [];
  const sheetEntry = [...files.entries()]
    .filter(([name]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))[0];
  if (!sheetEntry) throw new Error("El Excel no contiene una hoja de datos.");
  const sheet = parser.parseFromString(decoder.decode(sheetEntry[1]), "application/xml");
  const rows = Array.from(sheet.getElementsByTagName("row")).map((row) => {
    const values: string[] = [];
    Array.from(row.getElementsByTagName("c")).forEach((cell) => {
      const ref = cell.getAttribute("r") || "";
      const letters = ref.match(/[A-Z]+/i)?.[0]?.toUpperCase() || "A";
      let column = 0;
      for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
      const type = cell.getAttribute("t");
      const raw = cell.getElementsByTagName("v")[0]?.textContent || "";
      const inline = Array.from(cell.getElementsByTagName("t")).map((t) => t.textContent || "").join("");
      values[column - 1] = type === "s" ? (shared[Number(raw)] || "") : type === "inlineStr" ? inline : raw;
    });
    return values;
  }).filter((row) => row.some((value) => String(value || "").trim()));
  if (rows.length < 2) throw new Error("El Excel debe tener encabezados y al menos una fila.");
  const headers = rows[0].map((value) => normalizeCsvHeader(String(value || "")));
  return rows.slice(1).map((row) =>
    Object.fromEntries(headers.map((header, index) => [header, String(row[index] ?? "").trim()])),
  );
}
async function parseImportRecords(file: File) {
  const extension = file.name.toLowerCase().split(".").pop();
  if (extension === "csv") return parseCsvRecords(await file.text());
  if (extension === "xlsx") return parseXlsxRecords(file);
  if (extension === "xls")
    throw new Error("El formato .xls antiguo no es compatible. Ábrelo en Excel y guárdalo como .xlsx.");
  throw new Error("Formato no compatible. Usa Excel .xlsx o CSV.");
}
function normalizeCsvHeader(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}
function csvField(record: Record<string, string>, aliases: string[]) {
  const key = aliases
    .map(normalizeCsvHeader)
    .find((alias) => Object.prototype.hasOwnProperty.call(record, alias));
  return key ? record[key] : "";
}
function csvHasField(record: Record<string, string>, aliases: string[]) {
  return aliases
    .map(normalizeCsvHeader)
    .some((alias) => Object.prototype.hasOwnProperty.call(record, alias));
}
function csvStatus(value: string): Status {
  return normalizeCsvHeader(value) === "inactivo" ? "INACTIVO" : "ACTIVO";
}
function importedDni(value: string) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length === 7 ? digits.padStart(8, "0") : digits;
}
function importedRole(value: string): Role | undefined {
  const normalized = normalizeCsvHeader(value);
  if (normalized.includes("promotorpermanente")) return "PROMOTOR PERMANENTE";
  if (normalized.includes("promotorrotativo")) return "PROMOTOR ROTATIVO";
  if (normalized === "promotor" || normalized.includes("promotor"))
    return "PROMOTOR";
  if (normalized.includes("coordinador")) return "COORDINADOR";
  if (normalized.includes("analista")) return "ANALISTA";
  if (normalized.includes("supervisor")) return "SUPERVISOR";
  if (normalized.includes("trade")) return "TRADE";
  if (normalized.includes("admin")) return "ADMIN";
  if (normalized.includes("cliente")) return "CLIENTE";
  return undefined;
}
function csvNumber(value: string) {
  const normalized = value.replace(/[^\d,.-]/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}
function importedPriceFromRecord(
  record: Record<string, string>,
): ProductPrice | null {
  const sku = csvField(record, ["sku", "codigo", "codigoproducto"]);
  const unitPrice = csvNumber(
    csvField(record, ["preciounitario", "punitario", "precio"]),
  );
  if (!sku || unitPrice <= 0) return null;
  return {
    sku,
    product:
      csvField(record, ["producto", "descripcion", "nombreproducto"]) || sku,
    unitsPerPackage: csvNumber(
      csvField(record, ["und", "unidades", "unidadesporcaja"]),
    ),
    unitPrice,
    totalPrice: csvNumber(csvField(record, ["preciototal", "total"])),
    updatedAt: new Date().toISOString(),
  };
}
function csvMarketId(value: string, markets: Market[]) {
  const normalized = normalizeCsvHeader(value);
  return markets.find((market) =>
    [market.id, market.name, market.district].some(
      (candidate) => normalizeCsvHeader(candidate) === normalized,
    ),
  )?.id;
}
function importedUserFromRecord(
  record: Record<string, string>,
  index: number,
  markets: Market[],
): AppUser | null {
  const dni = importedDni(
    csvField(record, ["dni", "documento", "documentoidentidad"]),
  );
  const firstName = csvField(record, [
    "nombre",
    "nombrecompleto",
    "nombreyapellido",
    "nombres",
    "usuario",
  ]);
  const lastName = csvField(record, ["apellido", "apellidos"]);
  const name = [firstName, lastName].filter(Boolean).join(" ");
  const roleLabel = csvField(record, ["rol", "cargo", "perfil", "tipousuario"])
    .trim()
    .toUpperCase();
  const roleValue = importedRole(roleLabel);
  const marketValue = csvField(record, [
    "marketid",
    "idmercado",
    "idmerc",
    "mercadoid",
    "mercado",
    "market",
    "nombremercado",
  ]);
  const marketId = marketValue ? csvMarketId(marketValue, markets) : undefined;
  if (
    !/^\d{8}$/.test(dni) ||
    !name ||
    !roleValue ||
    (isZoneManagerRole(roleValue) && marketValue && !marketId)
  )
    return null;
  return {
    id:
      csvField(record, ["id", "codigo", "idusuario", "idpromotor"]) ||
      `USR-IMP-${index + 1}`,
    dni,
    name,
    role: roleValue,
    roleLabel: roleLabel || roleValue,
    marketId: isZoneManagerRole(roleValue) ? marketId : undefined,
    clientId:
      roleValue === "CLIENTE"
        ? csvField(record, ["idcliente", "clienteid", "codigocliente"]) ||
          undefined
        : undefined,
    password:
      csvField(record, ["clave", "password", "contrasena"]) || undefined,
    status: csvStatus(csvField(record, ["estado", "status"])),
  };
}
function importedMarketsFromRecords(records: Record<string, string>[]) {
  return records.flatMap<Market>((record) => {
    const id = csvField(record, ["idmerc", "idmercado", "id", "codigo"]);
    const name = csvField(record, ["nombredelmercado", "mercado", "nombre"]);
    if (!id || !name) return [];
    const department = (
      csvField(record, ["departamento"]) || "LIMA"
    ).toUpperCase();
    return [
      {
        id,
        department,
        region: (csvField(record, ["region"]) || department).toUpperCase(),
        province: (
          csvField(record, ["provincia", "ciudad"]) || department
        ).toUpperCase(),
        district: (csvField(record, ["distrito"]) || department).toUpperCase(),
        name: name.toUpperCase(),
        status: csvStatus(csvField(record, ["estado", "status"])),
      },
    ];
  });
}
function importedClientsFromRecords(
  records: Record<string, string>[],
  markets: Market[],
) {
  return records.flatMap<Client>((record) => {
    const code = csvField(record, ["codigo", "code", "codigocliente"]);
    const name = csvField(record, [
      "cliente",
      "nombre",
      "nombrecliente",
      "tienda",
      "razonsocial",
      "nombrecomercial",
    ]);
    const marketId = csvMarketId(
      csvField(record, [
        "marketid",
        "idmercado",
        "idmerc",
        "mercado",
        "market",
        "nombremercado",
      ]),
      markets,
    );
    if (!code || !name || !marketId) return [];
    return {
      id: csvField(record, ["id", "idcliente"]) || code,
      code,
      name,
      phone:
        csvField(record, ["celular", "telefono", "phone", "movil"]) ||
        undefined,
      marketId,
      status: csvStatus(csvField(record, ["estado", "status"])),
    };
  });
}
function mergeReferenceRows<T>(
  current: T[],
  incoming: T[],
  keyOf: (item: T) => string,
) {
  const merged = new Map(current.map((item) => [keyOf(item), item]));
  incoming.forEach((item) => {
    const key = keyOf(item);
    if (!key) return;
    const previous = merged.get(key);
    const defined = Object.fromEntries(
      Object.entries(item as Record<string, unknown>).filter(
        ([, value]) => value !== undefined,
      ),
    );
    merged.set(key, { ...(previous as object), ...defined } as T);
  });
  return Array.from(merged.values());
}
function mergeUsersByDni(current: AppUser[], incoming: AppUser[]) {
  const merged = new Map<string, AppUser>();
  [...current, ...incoming].forEach((user) => {
    const key = user.dni.trim();
    if (!key) return;
    const previous = merged.get(key);
    merged.set(key, {
      ...previous,
      ...user,
      password: user.password || previous?.password,
    });
  });
  return Array.from(merged.values());
}
function sessionAdminKey(user: AppUser) {
  const session = readStore<AppUser | null>("bt-session", null);
  return (
    user.password ||
    (session?.dni === user.dni ? session.password : undefined) ||
    ""
  );
}
// Formateadores creados una sola vez: toLocaleString con opciones crea uno nuevo en cada llamada
// y con miles de ventas era lo que más tiempo tomaba al dibujar las tablas.
const SALES_PAGE_SIZE = 100;
const DATE_TIME_FORMAT = new Intl.DateTimeFormat("es-PE", { dateStyle: "short", timeStyle: "short" });
const SOLES_FORMAT = new Intl.NumberFormat("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const KILOS_FORMAT = new Intl.NumberFormat("es-PE", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Invalid Date" : DATE_TIME_FORMAT.format(date);
}
function sortNewestByDate<T extends { id: string; date: string }>(items: T[]) {
  return [...items].sort(
    (first, second) =>
      second.date.localeCompare(first.date) ||
      second.id.localeCompare(first.id),
  );
}
function formatSoles(value: number | undefined) {
  return `S/ ${SOLES_FORMAT.format(Number(value ?? 0))}`;
}
function formatKilos(value: number | undefined) {
  return `${KILOS_FORMAT.format(Number(value ?? 0))} kg`;
}
function catalogProductForLegacyBrand(
  brand: string,
  productPrices: ProductPrice[] = [],
) {
  const normalizedBrand = normalizeCsvHeader(brand);
  const preferredProductByBrand: Record<string, string> = {
    costa: "paneton costa 800 gr",
    todinno: "paneton todinno todinnito",
    pasqualino: "pasqualino 800 gr",
  };
  const preferredName = preferredProductByBrand[normalizedBrand];
  const catalog = normalizedProducts(productPrices);
  const byPreferredName =
    preferredName &&
    catalog.find(
      (item) =>
        item.status === "ACTIVO" &&
        normalizeCsvHeader(item.brand || "") === normalizedBrand &&
        normalizeCsvHeader(item.product) === normalizeCsvHeader(preferredName),
    );
  if (byPreferredName) return byPreferredName;
  return catalog.find(
    (item) =>
      item.status === "ACTIVO" &&
      normalizeCsvHeader(item.brand || "") === normalizedBrand &&
      item.saleModes?.includes("PLANCHAS"),
  );
}

function catalogProductForSaleKey(
  key: string,
  productPrices: ProductPrice[] = [],
) {
  const catalog = normalizedProducts(productPrices).filter(
    (item) => item.status === "ACTIVO",
  );
  const normalizedKey = normalizeCsvHeader(key);
  if (!normalizedKey) return undefined;

  const bySku = catalog.find(
    (item) => normalizeCsvHeader(item.sku) === normalizedKey,
  );
  if (bySku) return bySku;

  const byProduct = catalog.find(
    (item) => normalizeCsvHeader(item.product) === normalizedKey,
  );
  if (byProduct) return byProduct;

  const byBrand = catalog.find(
    (item) => normalizeCsvHeader(item.brand || "") === normalizedKey,
  );
  if (byBrand) return catalogProductForLegacyBrand(itemBrand(byBrand), productPrices) || byBrand;

  const brandMatches = Array.from(
    new Set(
      catalog
        .map((item) => item.brand || "")
        .filter(Boolean)
        .filter((brand) => normalizedKey.includes(normalizeCsvHeader(brand))),
    ),
  );
  if (brandMatches.length === 1)
    return (
      catalogProductForLegacyBrand(brandMatches[0], productPrices) ||
      catalog.find(
        (item) =>
          normalizeCsvHeader(item.brand || "") ===
          normalizeCsvHeader(brandMatches[0]),
      )
    );

  return catalog.find((item) => {
    const normalizedProduct = normalizeCsvHeader(item.product);
    return (
      normalizedProduct.includes(normalizedKey) ||
      normalizedKey.includes(normalizedProduct)
    );
  });
}

function itemBrand(product: ProductPrice) {
  return product.brand || product.product;
}

function saleExportBreakdown(
  sale: Sale,
  productPrices: ProductPrice[] = [],
) {
  const catalog = normalizedProducts(productPrices);
  if (sale.mode === "PLANCHAS") {
    if (sale.planchaLines?.length) {
      return sale.planchaLines
        .filter((line) => Number(line.units) > 0)
        .map((line) => {
          const catalogProduct =
            catalog.find((item) => item.sku === line.sku) ||
            catalogProductForSaleKey(line.product || line.sku, productPrices);
          return {
            sku: catalogProduct?.sku || line.sku,
            product: catalogProduct?.product || line.product || line.sku,
            brand: catalogProduct?.brand || line.product || line.sku,
            label: catalogProduct?.product || line.product || line.sku,
            units: Number(line.units),
            unitPrice: Number(
              line.unitPrice || sale.unitPrices?.[line.sku] || 0,
            ),
          };
        });
    }
    return Object.entries(sale.mix || {})
      .filter(([, quantity]) => Number(quantity) > 0)
      .map(([key, quantity]) => {
        const catalogProduct =
          catalogProductForSaleKey(key, productPrices) ||
          catalogProductForLegacyBrand(key, productPrices);
        return {
          sku: catalogProduct?.sku || key,
          product: catalogProduct?.product || key,
          brand: catalogProduct?.brand || key,
          label: catalogProduct?.product || key,
          units: Number(quantity),
          unitPrice: Number(
            sale.unitPrices?.[key] ??
              sale.unitPrices?.[catalogProduct?.sku || ""] ??
              0,
          ),
        };
      });
  }

  const sku = Object.keys(sale.unitPrices || {})[0];
  const mixKey = Object.keys(sale.mix || {})[0] || "";
  const catalogProduct =
    catalog.find((item) => item.sku === sku) ||
    catalogProductForSaleKey(sku || mixKey, productPrices) ||
    catalogProductForSaleKey(mixKey, productPrices);
  const legacyProduct = products.find((item) => item.sku === sku);
  const brand =
    catalogProduct?.brand ||
    legacyProduct?.brand ||
    mixKey ||
    "Producto";
  const productLabel =
    catalogProduct?.product ||
    legacyProduct?.name ||
    mixKey ||
    brand;
  return [
    {
      sku: catalogProduct?.sku || sku,
      product: productLabel,
      brand,
      label: catalogProduct
        ? `${catalogProduct.brand} · ${catalogProduct.product}`
        : legacyProduct
          ? `${legacyProduct.brand} · ${legacyProduct.name}`
          : productLabel,
      units: sale.units,
      unitPrice: Number(
        sale.unitPrices?.[sku] ??
          (sale.units > 0 ? sale.amountSoles / sale.units : 0),
      ),
    },
  ];
}

type SalesSummaryRow = {
  key: string;
  region: string;
  city: string;
  soles: number;
  units: number;
  kilos: number;
  salesCount: number;
};
function saleWeightKg(sale: Sale) {
  if (Number(sale.weightKg) > 0) return Number(sale.weightKg);
  if (sale.mode === "UNIDADES") {
    const sku = Object.keys(sale.unitPrices || {})[0];
    return (
      sale.units * (products.find((item) => item.sku === sku)?.weightKg || 0)
    );
  }
  return Object.entries(sale.mix || {}).reduce(
    (sum, [brand, quantity]) =>
      sum +
      Number(quantity) *
        (planchaProducts[brand as keyof typeof planchaProducts]?.weightKg || 0),
    0,
  );
}
function aggregateSalesByRegionCity(sales: Sale[], markets: Market[]) {
  const marketMap = Object.fromEntries(
    markets.map((market) => [market.id, market]),
  );
  const grouped = new Map<string, SalesSummaryRow>();
  sales.forEach((sale) => {
    const market = marketMap[sale.marketId];
    const region =
      sale.marketRegion ||
      market?.region ||
      sale.marketDepartment ||
      market?.department ||
      "SIN REGIÓN";
    const city =
      sale.marketProvince ||
      market?.province ||
      sale.marketDistrict ||
      market?.district ||
      "SIN CIUDAD";
    const key = `${region} · ${city}`;
    const current = grouped.get(key) || {
      key,
      region,
      city,
      soles: 0,
      units: 0,
      kilos: 0,
      salesCount: 0,
    };
    current.soles += Number(sale.amountSoles) || 0;
    current.units += Number(sale.units) || 0;
    current.kilos += saleWeightKg(sale);
    current.salesCount += 1;
    grouped.set(key, current);
  });
  return Array.from(grouped.values()).sort(
    (first, second) => second.soles - first.soles,
  );
}
type SalesMetricRow = {
  key: string;
  label: string;
  subtitle: string;
  soles: number;
  units: number;
  kilos: number;
  salesCount: number;
};
function aggregateSalesMetrics(
  sales: Sale[],
  getGroup: (sale: Sale) => { key: string; label: string; subtitle: string },
) {
  const grouped = new Map<string, SalesMetricRow>();
  sales.forEach((sale) => {
    const group = getGroup(sale);
    const current = grouped.get(group.key) || {
      ...group,
      soles: 0,
      units: 0,
      kilos: 0,
      salesCount: 0,
    };
    current.soles += Number(sale.amountSoles) || 0;
    current.units += Number(sale.units) || 0;
    current.kilos += saleWeightKg(sale);
    current.salesCount += 1;
    grouped.set(group.key, current);
  });
  return Array.from(grouped.values()).sort(
    (first, second) => second.soles - first.soles,
  );
}
type MarketStockSummary = {
  marketId: string;
  tastingDelivered: number;
  tastingUsed: number;
  tastingRemaining: number;
  redemptionDelivered: RedemptionStock;
  redemptionUsed: RedemptionStock;
  redemptionRemaining: RedemptionStock;
};
function movementComponentQuantity(
  movement: InventoryMovement,
  itemId: RedemptionItemId,
) {
  const components =
    movement.canjeComponents ||
    canjeProducts.find((product) => product.id === movement.canjeProductId)
      ?.components;
  if (components)
    return (
      (Number(components[itemId]) || 0) *
      Math.max(0, Number(movement.quantity) || 0)
    );
  return movement.itemId === itemId
    ? Math.max(0, Number(movement.quantity) || 0)
    : 0;
}
function signedMovementComponentQuantity(
  movement: InventoryMovement,
  itemId: RedemptionItemId,
) {
  const components =
    movement.canjeComponents ||
    canjeProducts.find((product) => product.id === movement.canjeProductId)
      ?.components;
  if (components)
    return (Number(components[itemId]) || 0) * (Number(movement.quantity) || 0);
  return movement.itemId === itemId ? Number(movement.quantity) || 0 : 0;
}
function reconcileInventory(
  stored: MarketInventory[],
  movements: InventoryMovement[],
) {
  const normalized = normalizeInventory(stored);
  const marketIds = new Set([
    ...normalized.map((item) => item.marketId),
    ...movements
      .filter(
        (movement) =>
          !movement.promoterId &&
          [
            "AJUSTE_DEGUSTACION",
            "DEGUSTACION",
            "AJUSTE_CANJES",
            "CANJE",
          ].includes(movement.kind),
      )
      .map((movement) => movement.marketId),
  ]);
  return Array.from(marketIds).map((marketId) => {
    const current =
      normalized.find((item) => item.marketId === marketId) ||
      emptyInventory(marketId);
    const marketMovements = movements.filter(
      (movement) => movement.marketId === marketId && !movement.promoterId,
    );
    const tastingMovements = marketMovements.filter(
      (movement) =>
        movement.kind === "AJUSTE_DEGUSTACION" ||
        movement.kind === "DEGUSTACION",
    );
    const tastingStock = tastingMovements.length
      ? Math.max(
          0,
          tastingMovements.reduce(
            (total, movement) =>
              total +
              (movement.kind === "AJUSTE_DEGUSTACION"
                ? Number(movement.quantity) || 0
                : -Math.max(0, Number(movement.quantity) || 0)),
            0,
          ),
        )
      : current.tastingStock;
    const redemptionStock = redemptionItems.reduce((result, item) => {
      const itemMovements = marketMovements.filter(
        (movement) =>
          (movement.kind === "AJUSTE_CANJES" || movement.kind === "CANJE") &&
          (movement.itemId === item.id ||
            signedMovementComponentQuantity(movement, item.id) !== 0),
      );
      const stock = itemMovements.length
        ? Math.max(
            0,
            itemMovements.reduce(
              (total, movement) =>
                total +
                (movement.kind === "AJUSTE_CANJES"
                  ? signedMovementComponentQuantity(movement, item.id)
                  : -movementComponentQuantity(movement, item.id)),
              0,
            ),
          )
        : current.redemptionStock[item.id];
      return { ...result, [item.id]: stock };
    }, {} as RedemptionStock);
    return { ...current, tastingStock, redemptionStock };
  });
}
function sumMovementQuantities(
  movements: InventoryMovement[],
  marketId: string,
  kind: InventoryMovementKind,
  itemId?: RedemptionItemId,
) {
  return movements
    .filter(
      (movement) =>
        movement.marketId === marketId &&
        movement.kind === kind &&
        (!itemId || movementComponentQuantity(movement, itemId) > 0),
    )
    .reduce(
      (sum, movement) =>
        sum +
        (itemId
          ? movementComponentQuantity(movement, itemId)
          : Math.max(0, Number(movement.quantity) || 0)),
      0,
    );
}
function summarizeMarketStock(
  marketId: string,
  inventory: MarketInventory[],
  movements: InventoryMovement[],
): MarketStockSummary {
  const current =
    inventory.find((item) => item.marketId === marketId) ||
    emptyInventory(marketId);
  const tastingUsed = sumMovementQuantities(movements, marketId, "DEGUSTACION");
  const redemptionUsed = redemptionItems.reduce(
    (result, item) => ({
      ...result,
      [item.id]: sumMovementQuantities(movements, marketId, "CANJE", item.id),
    }),
    {} as RedemptionStock,
  );
  const tastingDelivered =
    DEFAULT_CAMPAIGN_TASTING_STOCK +
    movements
      .filter(
        (movement) =>
          movement.marketId === marketId &&
          movement.kind === "AJUSTE_DEGUSTACION",
      )
      .reduce(
        (sum, movement) => sum + Math.max(0, Number(movement.quantity) || 0),
        0,
      );
  const redemptionDelivered = redemptionItems.reduce(
    (result, item) => ({
      ...result,
      [item.id]:
        DEFAULT_CAMPAIGN_REDEMPTION_STOCK +
        movements
          .filter(
            (movement) =>
              movement.marketId === marketId &&
              movement.kind === "AJUSTE_CANJES" &&
              movement.itemId === item.id,
          )
          .reduce(
            (sum, movement) =>
              sum + Math.max(0, Number(movement.quantity) || 0),
            0,
          ),
    }),
    {} as RedemptionStock,
  );
  return {
    marketId,
    tastingDelivered,
    tastingUsed,
    tastingRemaining: current.tastingStock,
    redemptionDelivered,
    redemptionUsed,
    redemptionRemaining: current.redemptionStock,
  };
}
function sumRedemptionStock(stock: RedemptionStock) {
  return redemptionItems.reduce(
    (sum, item) => sum + (Number(stock[item.id]) || 0),
    0,
  );
}
function redemptionStockText(stock: RedemptionStock) {
  return redemptionItems
    .filter((item) => baseRedemptionItemIds().includes(item.id) || (Number(stock[item.id]) || 0) > 0)
    .map((item) => `${item.label}: ${Number(stock[item.id]) || 0}`)
    .join(" · ");
}
function isBelowStockThreshold(current: number, initial: number) {
  return (
    initial > 0 && current <= Math.floor(initial * LOW_STOCK_THRESHOLD_RATIO)
  );
}
function lowStockLabels(
  tastingStock: number,
  redemptionStock: RedemptionStock,
) {
  const lowItems = [
    ...(isBelowStockThreshold(tastingStock, DEFAULT_CAMPAIGN_TASTING_STOCK)
      ? ["Panetón degustación"]
      : []),
    ...redemptionItems
      .filter((item) =>
        isBelowStockThreshold(
          redemptionStock[item.id],
          DEFAULT_CAMPAIGN_REDEMPTION_STOCK_BY_ITEM[item.id],
        ),
      )
      .map((item) => item.label),
  ];
  return lowItems;
}
function calculatedPromoterStock(
  promoterId: string,
  sales: Sale[],
  movements: InventoryMovement[],
) {
  const redemptionStock = { ...DEFAULT_CAMPAIGN_REDEMPTION_STOCK_BY_ITEM };
  let tastingStock = DEFAULT_CAMPAIGN_TASTING_STOCK;
  movements.forEach((movement) => {
    if (movement.promoterId !== promoterId) return;
    const quantity = Math.max(0, Number(movement.quantity) || 0);
    if (movement.kind === "AJUSTE_DEGUSTACION") tastingStock += quantity;
    if (movement.kind === "DEGUSTACION") tastingStock -= quantity;
    if (movement.kind === "AJUSTE_CANJES") {
      redemptionItems.forEach((item) => {
        redemptionStock[item.id] += Math.max(
          0,
          movementComponentQuantity(movement, item.id),
        );
      });
    }
  });
  sales.forEach((sale) => {
    if (sale.promoterId !== promoterId || !sale.bonus) return;
    const requirements = saleRedemptionRequirements(sale);
    redemptionItems.forEach((item) => {
      redemptionStock[item.id] -= Math.max(
        0,
        Number(requirements[item.id]) || 0,
      );
    });
  });
  return {
    tastingStock: Math.max(0, Math.floor(tastingStock)),
    redemptionStock: redemptionItems.reduce(
      (result, item) => ({
        ...result,
        [item.id]: Math.max(
          0,
          Math.floor(Number(redemptionStock[item.id]) || 0),
        ),
      }),
      {} as RedemptionStock,
    ),
  };
}
function aggregateSalesByRegion(sales: Sale[], markets: Market[]) {
  const marketMap = Object.fromEntries(
    markets.map((market) => [market.id, market]),
  );
  return aggregateSalesMetrics(sales, (sale) => {
    const market = marketMap[sale.marketId];
    const region =
      sale.marketRegion ||
      market?.region ||
      sale.marketDepartment ||
      market?.department ||
      "SIN REGIÓN";
    return { key: region, label: region, subtitle: "Región" };
  });
}
function aggregateSalesByMarket(sales: Sale[], markets: Market[]) {
  const marketMap = Object.fromEntries(
    markets.map((market) => [market.id, market]),
  );
  return aggregateSalesMetrics(sales, (sale) => {
    const market = marketMap[sale.marketId];
    return {
      key: sale.marketId,
      label: market?.name || "MERCADO NO IDENTIFICADO",
      subtitle: `${sale.marketRegion || market?.region || sale.marketDepartment || market?.department || "SIN REGIÓN"} · ${sale.marketProvince || market?.province || sale.marketDistrict || market?.district || "SIN CIUDAD"}`,
    };
  });
}
function aggregateSalesByPromoter(sales: Sale[], users: AppUser[]) {
  const userMap = Object.fromEntries(users.map((user) => [user.id, user]));
  return aggregateSalesMetrics(sales, (sale) => {
    const promoter = userMap[sale.promoterId];
    const role =
      sale.promoterRoleLabel ||
      promoter?.roleLabel ||
      sale.promoterRole ||
      promoter?.role;
    return {
      key: sale.promoterId,
      label: promoter?.name || "PROMOTOR NO IDENTIFICADO",
      subtitle: promoter
        ? `DNI ${promoter.dni} · Rol: ${role || "ROL NO IDENTIFICADO"}`
        : `Rol: ${role || "ROL NO IDENTIFICADO"}`,
    };
  });
}
function saleMarketLocation(sale: Sale, markets: Market[]) {
  const market = markets.find((item) => item.id === sale.marketId);
  return {
    region: sale.marketRegion || market?.region || "SIN REGIÓN",
    department:
      sale.marketDepartment || market?.department || "SIN DEPARTAMENTO",
    province: sale.marketProvince || market?.province || "SIN PROVINCIA",
    district: sale.marketDistrict || market?.district || "SIN DISTRITO",
  };
}
function saleMarketLocationText(sale: Sale, markets: Market[]) {
  const location = saleMarketLocation(sale, markets);
  return `${location.region} · ${location.department} · ${location.province} · ${location.district}`;
}
function enrichSaleMarketLocation(sale: Sale, markets: Market[]) {
  const market = markets.find((item) => item.id === sale.marketId);
  if (!market) return sale;
  const marketRegion = sale.marketRegion || market.region || market.department;
  const marketDepartment = sale.marketDepartment || market.department;
  const marketProvince = sale.marketProvince || market.province;
  const marketDistrict = sale.marketDistrict || market.district;
  if (
    sale.marketRegion === marketRegion &&
    sale.marketDepartment === marketDepartment &&
    sale.marketProvince === marketProvince &&
    sale.marketDistrict === marketDistrict
  )
    return sale;
  return {
    ...sale,
    marketRegion,
    marketDepartment,
    marketProvince,
    marketDistrict,
  };
}
function aggregateSalesByBrand(
  sales: Sale[],
  productPrices: ProductPrice[] = [],
) {
  const grouped = new Map<string, SalesMetricRow>();
  sales.forEach((sale) => {
    const breakdown = saleExportBreakdown(sale, productPrices);
    const effectiveBreakdown = breakdown.length
      ? breakdown
      : [
          {
            sku: "",
            product: "SIN MARCA",
            brand: "SIN MARCA",
            label: "SIN MARCA",
            units: sale.units,
            unitPrice:
              sale.units > 0 ? Number(sale.amountSoles) / sale.units : 0,
          },
        ];
    effectiveBreakdown.forEach((item) => {
      const units = Number(item.units) || 0;
      if (units <= 0) return;
      const resolvedBrand =
        catalogProductForSaleKey(String(item.brand || ""), productPrices)
          ?.brand ||
        item.brand ||
        "SIN MARCA";
      const key = String(resolvedBrand).toUpperCase();
      const amount =
        sale.mode === "PLANCHAS"
          ? units * Number(item.unitPrice || 0)
          : sale.units > 0
            ? sale.amountSoles * (units / sale.units)
            : 0;
      const catalogProduct =
        catalogProductForSaleKey(String(item.sku || item.product || ""), productPrices) ||
        catalogProductForSaleKey(String(item.brand || ""), productPrices);
      const kilos =
        units * Number(catalogProduct?.weightKg || 0);
      const current = grouped.get(key) || {
        key,
        label: key,
        subtitle: "Marca",
        soles: 0,
        units: 0,
        kilos: 0,
        salesCount: 0,
      };
      current.soles += amount;
      current.units += units;
      current.kilos += kilos;
      current.salesCount += 1;
      grouped.set(key, current);
    });
  });
  return Array.from(grouped.values()).sort(
    (first, second) => second.units - first.units,
  );
}

type PresentationSalesRow = {
  presentation: "CAJA" | "BOLSA" | "LATA" | "SIN PRESENTACIÓN";
  units: number;
  soles: number;
  products: Set<string>;
};

function aggregateSalesByPresentation(
  sales: Sale[],
  productPrices: ProductPrice[] = [],
) {
  const grouped = new Map<string, PresentationSalesRow>();
  sales.forEach((sale) => {
    const breakdown = saleExportBreakdown(sale, productPrices);
    breakdown.forEach((item) => {
      const catalogProduct =
        catalogProductForSaleKey(String(item.sku || item.product || ""), productPrices) ||
        catalogProductForSaleKey(String(item.brand || ""), productPrices);
      const presentation =
        catalogProduct?.presentation ||
        sale.presentation ||
        "SIN PRESENTACIÓN";
      const key = presentation;
      const units = Number(item.units) || 0;
      if (units <= 0) return;
      const soles =
        sale.units > 0
          ? Number(sale.amountSoles || 0) * (units / Number(sale.units || 1))
          : units * Number(item.unitPrice || 0);
      const current =
        grouped.get(key) ||
        {
          presentation,
          units: 0,
          soles: 0,
          products: new Set<string>(),
        };
      current.units += units;
      current.soles += soles;
      if (item.product) current.products.add(String(item.product));
      grouped.set(key, current);
    });
  });
  const order = ["CAJA", "BOLSA", "LATA", "SIN PRESENTACIÓN"];
  return Array.from(grouped.values()).sort(
    (a, b) => order.indexOf(a.presentation) - order.indexOf(b.presentation),
  );
}

function parseSoles(value: string) {
  return Number(value.replace(",", "."));
}
function syncStatus(): SyncStatus {
  return "PENDIENTE";
}
function movementLabel(
  kind: InventoryMovementKind,
  itemId?: RedemptionItemId,
  canjeProductId?: CanjeProductId,
) {
  const itemSuffix = canjeProductId
    ? ` · ${canjeProducts.find((product) => product.id === canjeProductId)?.label || "Canje"}`
    : itemId
      ? ` · ${redemptionLabel(itemId)}`
      : "";
  return `${kind === "CANJE" ? "Canje registrado" : kind === "DEGUSTACION" ? "Degustación declarada" : kind === "AJUSTE_DEGUSTACION" ? "Ajuste de degustación" : "Ajuste de canjes"}${itemSuffix}`;
}
function movementAmount(movement: InventoryMovement) {
  if (movement.kind === "CANJE" || movement.kind === "DEGUSTACION")
    return -movement.quantity;
  return movement.quantity;
}
function redemptionLabel(itemId?: RedemptionItemId) {
  return redemptionItems.find((item) => item.id === itemId)?.label || "Premio";
}
function canjeProductLabel(canjeProductId?: CanjeProductId, fallback?: string) {
  return (
    canjeProducts.find((product) => product.id === canjeProductId)?.label ||
    fallback ||
    "Canje"
  );
}
function parseBonusItems(bonus?: string): Partial<RedemptionStock> {
  if (!bonus) return {};
  const text = bonus.toUpperCase();
  const requirements: Partial<RedemptionStock> = {};
  const match = (itemId: RedemptionItemId, pattern: RegExp) => {
    const found = text.match(pattern);
    if (found) requirements[itemId] = Number(found[1]);
  };
  match("AVENA", /(\d+)\s+AVENA(?:S)?/);
  match("BATEA", /(\d+)\s+BATEA(?:S)?/);
  match("MANDIL", /(\d+)\s+MANDIL(?:ES)?/);
  match("SPAGHETTI", /(\d+)\s+SPAGHETTI/);
  match("LECHE", /(\d+)\s+(?:BOTELLAS?\s+DE\s+)?LECHE/);
  match("TODINNITO_CANJE", /(\d+)\s+(?:UN\s+DE\s+)?TODINNITO/);
  match("GORRO", /(\d+)\s+GORRO/);
  match("POLO", /(\d+)\s+POLO/);
  match("CHALECO", /(\d+)\s+CHALECO/);
  return requirements;
}
function requiredRedemptionEntries(requirements: Partial<RedemptionStock>) {
  return redemptionItems
    .filter((item) => (requirements[item.id] || 0) > 0)
    .map((item) => [item.id, requirements[item.id] || 0] as const);
}
function multiplyRedemptionRequirements(
  requirements: Partial<RedemptionStock>,
  count: number,
) {
  return redemptionItems.reduce(
    (result, item) => ({
      ...result,
      [item.id]: (requirements[item.id] || 0) * count,
    }),
    {} as Partial<RedemptionStock>,
  );
}
function saleRedemptionRequirements(sale: Sale) {
  if (!sale.bonus) return {} as Partial<RedemptionStock>;
  const storedRequirements = redemptionItems.reduce(
    (result, item) => ({
      ...result,
      [item.id]: Math.max(0, Number(sale.redemptionItems?.[item.id]) || 0),
    }),
    {} as Partial<RedemptionStock>,
  );
  if (redemptionItems.some((item) => (storedRequirements[item.id] || 0) > 0))
    return storedRequirements;
  return multiplyRedemptionRequirements(
    parseBonusItems(sale.bonus),
    Math.max(1, Math.floor(Number(sale.redemptionCount) || 1)),
  );
}
function redemptionRuleFactor(rule: RedemptionRule, quantity: number) {
  if (!rule.repeatable) return 1;
  const step = Math.max(0, Number(rule.stepQuantity) || Number(rule.minQuantity) || 0);
  return step > 0 ? Math.max(1, Math.floor(quantity / step)) : 1;
}
function redemptionRuleMatches(
  rule: RedemptionRule,
  input: {
    mode: "UNIDADES" | "PLANCHAS";
    units: number;
    planchas: number;
    skus: string[];
    accessory: "MANDIL" | "BATEA" | "NINGUNO";
    date: Date;
  },
) {
  if (rule.status !== "ACTIVO" || rule.saleMode !== input.mode) return false;
  const time = input.date.getTime();
  if (rule.validFrom && time < new Date(rule.validFrom).getTime()) return false;
  if (rule.validTo && time > new Date(rule.validTo).getTime()) return false;
  if (rule.accessory !== input.accessory) return false;
  if (
    rule.eligibleSkus.length &&
    input.skus.some((sku) => !rule.eligibleSkus.includes(sku))
  )
    return false;
  const quantity = rule.quantityBasis === "UNITS" ? input.units : input.planchas;
  if (rule.minExclusive ? quantity <= rule.minQuantity : quantity < rule.minQuantity)
    return false;
  if (rule.maxQuantity != null && quantity > rule.maxQuantity) return false;
  if (rule.repeatable) {
    const step = Math.max(0, Number(rule.stepQuantity) || Number(rule.minQuantity) || 0);
    if (step <= 0 || quantity < step) return false;
  }
  return true;
}
function resolveRedemptionRule(
  rules: RedemptionRule[],
  input: {
    mode: "UNIDADES" | "PLANCHAS";
    units: number;
    planchas: number;
    skus: string[];
    accessory: "MANDIL" | "BATEA" | "NINGUNO";
    date: Date;
    multiplier?: number;
  },
) {
  const rule = [...rules]
    .filter((candidate) => redemptionRuleMatches(candidate, input))
    .sort((a, b) => a.priority - b.priority || a.code.localeCompare(b.code))[0];
  if (!rule) return null;
  const repeatFactor = redemptionRuleFactor(
    rule,
    rule.quantityBasis === "UNITS" ? input.units : input.planchas,
  );
  const tradeFactor =
    input.mode === "PLANCHAS" && input.planchas >= 80
      ? Math.max(1, Math.min(4, Number(input.multiplier) || 1))
      : 1;
  const appliedFactor = repeatFactor * tradeFactor;
  const items = redemptionItems.reduce(
    (result, item) => ({
      ...result,
      [item.id]:
        Math.max(0, Math.floor(Number(rule.items[item.id]) || 0)) * appliedFactor,
    }),
    {} as Partial<RedemptionStock>,
  );
  return { rule, items, appliedFactor };
}
function inferRedemptionRuleForSale(sale: Sale, rules: RedemptionRule[]) {
  if (sale.redemptionRuleId)
    return rules.find((rule) => rule.id === sale.redemptionRuleId) || null;
  const requirements = saleRedemptionRequirements(sale);
  return (
    rules.find((rule) =>
      redemptionItems.every(
        (item) =>
          Math.max(0, Number(requirements[item.id]) || 0) ===
          Math.max(0, Number(rule.items[item.id]) || 0),
      ),
    ) || null
  );
}

function planchaCanjeRequirements(
  planchas: number,
  date: Date,
  accessory: "MANDIL" | "BATEA" | "NINGUNO",
  multiplier = 1,
): Partial<RedemptionStock> {
  const month = date.getMonth() + 1;
  const m10Avena = month === 12 ? 30 : 24;
  let avena = 0;
  let spaghetti = 0;
  let accessoryQty = 0;
  if (planchas >= 81) {
    // 81 o más = dinámica de 80 + dinámica de 10.
    avena = 144 + m10Avena;
    spaghetti = 110;
    accessoryQty = 5;
  } else if (planchas >= 80) {
    avena = 144;
    spaghetti = 100;
    accessoryQty = 4;
  } else if (planchas >= 20) {
    avena = m10Avena * 2;
    spaghetti = 20;
    accessoryQty = 2;
  } else if (planchas >= 14) {
    avena = m10Avena + 12;
    spaghetti = 13;
    accessoryQty = 1;
  } else if (planchas >= 11) {
    avena = m10Avena + 3;
    spaghetti = 11;
    accessoryQty = 1;
  } else if (planchas >= 10) {
    avena = m10Avena;
    spaghetti = 10;
    accessoryQty = 1;
  } else if (planchas >= 8) {
    avena = 24;
    spaghetti = 6;
  } else if (planchas >= 5) {
    avena = 15;
    spaghetti = 4;
  } else if (planchas >= 4) {
    avena = 12;
    spaghetti = 3;
  } else if (planchas >= 2) {
    avena = 6;
    spaghetti = 2;
  } else if (planchas >= 1) {
    avena = 3;
    spaghetti = 1;
  }
  const factor = planchas >= 80 ? Math.max(1, Math.min(4, multiplier)) : 1;
  const requirements: Partial<RedemptionStock> = {
    AVENA: avena * factor,
    SPAGHETTI: spaghetti * factor,
  };
  if (planchas >= 10 && accessory !== "NINGUNO" && accessoryQty > 0)
    requirements[accessory] = accessoryQty * factor;
  return requirements;
}
function canjeRequirementsLabel(requirements: Partial<RedemptionStock>) {
  return requiredRedemptionEntries(requirements)
    .map(([itemId, quantity]) => `${quantity} ${redemptionLabel(itemId)}`)
    .join(" + ");
}

function bonusProductsFor(
  mode: "UNIDADES" | "PLANCHAS",
  total: number,
  planchas: number,
  stock: RedemptionStock,
  date = new Date(),
) {
  const activeProducts = activeCanjeProducts(date, stock);
  // Unidades: 1 und = 1 Avena, 2 und = 2 Avenas, de 3 a 5 und = 2 Avenas.
  if (mode === "UNIDADES")
    return total >= 1 && total <= 2
      ? canjeProducts.filter((product) => product.id === "CANJE_AVENA_1")
      : total >= 3 && total <= 5
        ? canjeProducts.filter((product) => product.id === "CANJE_AVENA_2")
        : [];
  if (planchas >= 80) {
    const fixed = canjeProducts.find(
      (product) => product.id === "CANJE_AVENA_144_SPAGHETTI_100",
    );
    const seasonal = activeProducts.find(
      (product) => product.components.AVENA === 144,
    );
    return [fixed, seasonal].filter(
      (product, index, products) =>
        Boolean(product) &&
        products.findIndex((item) => item?.id === product?.id) === index,
    ) as typeof canjeProducts;
  }
  if (planchas === 10) {
    const fixed = canjeProducts.find(
      (product) => product.id === "CANJE_AVENA_24_SPAGHETTI_10",
    );
    const seasonal = activeProducts.find(
      (product) =>
        product.components.SPAGHETTI === 10 &&
        product.id !== "CANJE_AVENA_144_SPAGHETTI_100",
    );
    return [fixed, seasonal].filter(
      (product, index, products) =>
        Boolean(product) &&
        products.findIndex((item) => item?.id === product?.id) === index,
    ) as typeof canjeProducts;
  }
  const productId =
    planchas === 4
      ? "CANJE_AVENA_12_SPAGHETTI_3"
      : planchas === 1
        ? "CANJE_AVENA_3_SPAGHETTI_1"
        : undefined;
  return activeProducts.filter((product) => product.id === productId);
}

function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <img
      className={`logo ${compact ? "logo-invert" : ""}`}
      src="/below-trade-logo.png"
      alt="Below Trade"
      data-testid="img-below-trade-logo"
    />
  );
}
function Btn({
  children,
  onClick,
  variant = "primary",
  disabled = false,
  type = "button",
  className = "",
  testId,
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "dark" | "outline" | "ghost" | "danger";
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
  testId?: string;
  title?: string;
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={`btn btn-${variant} ${className}`}
      data-testid={testId}
      title={title}
      aria-label={title}
    >
      {children}
    </button>
  );
}
function CsvImportButton({
  label,
  onImport,
  testId,
}: {
  label: string;
  onImport: (file: File) => Promise<void>;
  testId: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const chooseFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setLoading(true);
    try {
      await onImport(file);
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <input
        ref={inputRef}
        className="csv-file-input"
        type="file"
        accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.xls,application/vnd.ms-excel"
        onChange={chooseFile}
      />
      <Btn
        variant="outline"
        onClick={() => inputRef.current?.click()}
        disabled={loading}
        testId={testId}
      >
        {loading ? <RefreshCw className="spin" /> : <Upload />}
        {loading ? "Leyendo archivo..." : label}
      </Btn>
    </>
  );
}
function CsvExampleButton({
  onDownload,
  testId,
}: {
  onDownload: () => void;
  testId: string;
}) {
  return (
    <Btn variant="outline" onClick={onDownload} testId={testId}>
      <Download /> Descargar ejemplo
    </Btn>
  );
}
function Input({
  value,
  onChange,
  placeholder,
  type = "text",
  min,
  max,
  step,
  maxLength,
  autoComplete,
  readOnly = false,
  disabled = false,
  testId,
}: {
  value: string | number;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  autoComplete?: string;
  readOnly?: boolean;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <input
      className="input"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      type={type}
      min={min}
      max={max}
      step={step}
      maxLength={maxLength}
      autoComplete={autoComplete}
      readOnly={readOnly}
      disabled={disabled}
      data-testid={testId}
    />
  );
}
function Field({
  label,
  children,
  className = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`field ${className}`}>
      <span className="form-label">{label}</span>
      {children}
    </label>
  );
}
function SelectField({
  label,
  value,
  onChange,
  items,
  placeholder = "Seleccionar",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  items: { value: string; label: string }[];
  placeholder?: string;
}) {
  return (
    <Field label={label}>
      <select
        className="select"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-testid={`select-${label.toLowerCase().replace(/ /g, "-")}`}
      >
        <option value="">{placeholder}</option>
        {items.map((item) => (
          <option value={item.value} key={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </Field>
  );
}
function Empty({
  title = "Aún no hay ventas",
  detail = "Los registros aparecerán aquí.",
}: {
  title?: string;
  detail?: string;
}) {
  return (
    <div className="empty" data-testid="empty-state">
      <ShoppingBag />
      <h3>{title}</h3>
      <p>{detail}</p>
    </div>
  );
}
function StatusPill({ status }: { status: string }) {
  const className =
    status === "PENDIENTE"
      ? "pending"
      : status === "INACTIVO"
        ? "inactive"
        : status === "SINCRONIZADA"
          ? "synced"
          : "active";
  return (
    <span
      className={`status ${className}`}
      data-testid={`status-${status.toLowerCase()}`}
    >
      {status}
    </span>
  );
}
function driveFileId(value: string) {
  const filePath = value.match(/drive\.google\.com\/file\/d\/([^/?]+)/i);
  if (filePath?.[1]) return filePath[1];
  try {
    const id = new URL(value).searchParams.get("id");
    return id || null;
  } catch {
    return null;
  }
}
function photoImageSource(value: string) {
  const id = driveFileId(value);
  return id ? `/api/evidence-photos/drive/${encodeURIComponent(id)}` : value;
}
function photoExportLink(value?: string) {
  if (!value) return "";
  const source = photoImageSource(value);
  if (/^(https?:\/\/|data:image\/|blob:)/.test(source)) return source;
  if (!source.startsWith("/")) return "";
  return `${window.location.origin}${source.startsWith("/") ? source : `/${source}`}`;
}
function PhotoThumbnail({ label, src }: { label: string; src?: string }) {
  const isAvailable = Boolean(
    src && /^(https?:\/\/|\/|data:image\/|blob:)/.test(src),
  );
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [src]);
  if (!src || !isAvailable) {
    return (
      <span
        className="photo-thumbnail pending"
        title={src ? "Foto pendiente de sincronización" : "Sin foto"}
      >
        <Camera />
        <small>
          {label}
          <br />
          Pendiente
        </small>
      </span>
    );
  }
  if (imageFailed) {
    return (
      <a
        className="photo-thumbnail pending"
        href={photoImageSource(src)}
        target="_blank"
        rel="noreferrer"
        title={`Visualizar ${label}`}
      >
        <Camera />
        <small>
          {label}
          <br />
          Ver foto
        </small>
      </a>
    );
  }
  return (
    <a
      className="photo-thumbnail"
      href={photoImageSource(src)}
      target="_blank"
      rel="noreferrer"
      title={`Visualizar ${label}`}
    >
      <img
        src={photoImageSource(src)}
        alt={label}
        loading="lazy"
        onError={() => setImageFailed(true)}
      />
      <small>{label}</small>
    </a>
  );
}
function PhotoField({
  label,
  hint,
  file,
  setFile,
  disabled = false,
  uploadedUrl,
  uploading = false,
  source = "camera",
}: {
  label: string;
  hint: string;
  file: File | null;
  setFile: (file: File | null) => void;
  disabled?: boolean;
  uploadedUrl?: string;
  uploading?: boolean;
  source?: "camera" | "gallery";
}) {
  return (
    <label
      className={`photo-field ${uploadedUrl ? "ready" : file ? "pending" : ""} ${disabled ? "disabled" : ""}`}
      data-testid={`photo-field-${label.toLowerCase().replace(/ /g, "-")}`}
    >
      <input
        type="file"
        accept="image/*"
        capture={source === "camera" ? "environment" : undefined}
        disabled={disabled}
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
      />
      {uploadedUrl ? (
        <img src={photoImageSource(uploadedUrl)} alt={label} loading="lazy" />
      ) : (
        <span>{source === "gallery" ? <Upload /> : <Camera />}</span>
      )}
      <strong>{file ? file.name : label}</strong>
      <small>
        {uploadedUrl
          ? "Foto subida a DigitalOcean Spaces"
          : uploading
            ? "Subiendo foto a DigitalOcean Spaces..."
            : file
              ? "Esperando subida a DigitalOcean Spaces"
              : hint}
      </small>
    </label>
  );
}

function ToastView({
  toast,
  clear,
}: {
  toast: Toast | null;
  clear: () => void;
}) {
  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(clear, 3200);
    return () => window.clearTimeout(timer);
  }, [toast, clear]);
  return toast ? (
    <div
      className={`toast ${toast.error ? "error" : ""}`}
      role="status"
      data-testid="status-feedback"
    >
      {toast.message}
    </div>
  ) : null;
}
function Modal({
  title,
  detail,
  children,
  close,
  className = "",
}: {
  className?: string;
  title: string;
  detail: string;
  children: ReactNode;
  close: () => void;
}) {
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target) close();
      }}
    >
      <section
        className={`modal ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            <p>{detail}</p>
          </div>
          <button
            className="icon-button"
            onClick={close}
            aria-label="Cerrar"
            data-testid="button-close-modal"
          >
            <X />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

function Login({
  users,
  onLogin,
  notify,
}: {
  users: AppUser[];
  onLogin: (user: AppUser) => void;
  notify: (message: string, error?: boolean) => void;
}) {
  const [dni, setDni] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const submit = async () => {
    setLoading(true);
    try {
      if (navigator.onLine) {
        const response = await fetch(APP_STORAGE_LOGIN, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dni, password }),
        });
        const payload = (await response.json()) as {
          user?: AppUser;
          token?: string;
          message?: string;
        };
        if (!response.ok || !payload.user) {
          notify(payload.message || "DNI o clave incorrectos", true);
          return;
        }
        writeSessionToken(payload.token || "");
        // Con huella y pase, la clave ya no se guarda en el dispositivo.
        const remembered = Boolean(payload.token) && (await rememberOfflineLogin(payload.user, password));
        const user = remembered ? { ...payload.user } : { ...payload.user, password };
        writeStore("bt-session", user);
        if (remembered) removeStoredPassword(user.dni);
        onLogin(user);
        return;
      }
      const verified = await verifyOfflineLogin(dni, password);
      const legacyUser = verified
        ? null
        : users.find(
            (item) =>
              item.dni === dni &&
              item.password === password &&
              item.status === "ACTIVO",
          ) || null;
      const catalogUser = users.find((item) => item.dni === dni);
      const user = verified
        ? catalogUser && !isArchivedUser(catalogUser) && catalogUser.status !== "INACTIVO"
          ? { ...verified, ...catalogUser, password: undefined }
          : catalogUser
            ? null
            : verified
        : legacyUser;
      if (user) setOfflineCredential({ dni, password });
      if (!user) {
        notify(
          "Sin conexión: usa una cuenta que ya haya ingresado en este dispositivo",
          true,
        );
        return;
      }
      writeStore("bt-session", user);
      onLogin(user);
    } catch {
      notify("No se pudo validar el acceso con el servidor", true);
    } finally {
      setLoading(false);
    }
  };
  return (
    <main className="login-shell">
      <section className="login-hero">
        <Logo compact />
        <div className="hero-copy">
          <span className="eyebrow">CAMPAÑA 2026</span>
          <h1>Panetones Molitalia</h1>
          <p>
            Ventas, clientes, dinámicas y evidencias en una sola aplicación.
          </p>
        </div>
        <div className="hero-foot">
          <span /> Captura segura para trabajo en campo
        </div>
      </section>
      <section className="login-panel">
        <form
          className="login-card"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="mobile-logo">
            <Logo />
          </div>
          <div className="login-heading">
            <span className="icon-disc">
              <ShieldCheck />
            </span>
            <div>
              <h2>Bienvenido</h2>
              <p>Ingresa con tu DNI y clave.</p>
            </div>
          </div>
          <Field label="DNI">
            <Input
              value={dni}
              onChange={(value) => setDni(value.replace(/\D/g, ""))}
              placeholder="12345678"
              maxLength={8}
              autoComplete="username"
              testId="input-dni"
            />
          </Field>
          <Field label="Clave">
            <Input
              value={password}
              onChange={setPassword}
              placeholder="Ingresa tu clave"
              type="password"
              autoComplete="current-password"
              testId="input-password"
            />
          </Field>
          <Btn
            className="primary full"
            type="submit"
            disabled={loading}
            testId="button-login"
          >
            {loading ? "Validando..." : "Ingresar"}
          </Btn>
          <div className="login-note">
            <Smartphone /> Instalable en iPhone y Android
          </div>
        </form>
      </section>
    </main>
  );
}

function Shell({
  user,
  logout,
  theme,
  toggleTheme,
  children,
}: {
  user: AppUser;
  logout: () => void;
  theme: "light" | "dark";
  toggleTheme: () => void;
  children: ReactNode;
}) {
  const [online, setOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine,
  );
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return (
    <div className="bt-app">
      <header className="topbar">
        <Logo compact />
        <div className="campaign">
          <small>Campaña</small>
          <strong>Panetones Molitalia</strong>
        </div>
        <div className="top-user">
          <Btn
            variant="ghost"
            className="theme-toggle"
            onClick={toggleTheme}
            testId="button-toggle-theme"
          >
            {theme === "dark" ? <Sun /> : <Moon />}
            <span>{theme === "dark" ? "Día" : "Noche"}</span>
          </Btn>
          <div className="top-user-info">
            {/* El promotor ya tiene su saludo grande en Inicio. */}
            <strong data-testid="topbar-greeting">
              {isPromoterRole(user.role) ? user.name : `Hola, ${displayPersonName(user.name)}`}
            </strong>
            <small>
              {user.roleLabel || user.role}
              {user.role === "COORDINADOR" ? " · SOLO LECTURA" : ""}
            </small>
          </div>
          {!isPromoterRole(user.role) && (
            <Btn variant="ghost" onClick={logout} testId="button-logout">
              <LogOut /> Salir
            </Btn>
          )}
        </div>
      </header>
      {!online && (
        <div
          className="offline-bar"
          role="status"
          aria-live="polite"
          data-testid="status-offline"
        >
          <WifiOff /> Sin conexión · cambios guardados en este dispositivo
        </div>
      )}
      {children}
    </div>
  );
}

// "MARCO CORDERO GARRIDO" → "Marco Cordero Garrido" (los nombres llegan en mayúsculas).
function displayPersonName(name?: string) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/(^|[\s'-])([a-záéíóúñü])/g, (_match, start: string, letter: string) => start + letter.toUpperCase());
}

function Stat({
  icon,
  label,
  value,
  note,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  note: string;
}) {
  return (
    <article
      className="stat"
      data-testid={`metric-${label.toLowerCase().replace(/ /g, "-")}`}
    >
      <span className="stat-icon">{icon}</span>
      <div>
        <p>{label}</p>
        <strong>{value.toLocaleString("es-PE")}</strong>
        <small>{note}</small>
      </div>
    </article>
  );
}
function DownloadCard({
  title,
  detail,
  onClick,
}: {
  title: string;
  detail: string;
  onClick: () => void;
}) {
  return (
    <article className="download-card">
      <span>
        <Download />
      </span>
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
      </div>
      <Btn
        variant="outline"
        onClick={onClick}
        testId={`button-download-${title.toLowerCase()}`}
      >
        <Download /> Descargar
      </Btn>
    </article>
  );
}

type EditableRecord = {
  collection: "markets" | "users" | "attendance" | "movements";
  record: Record<string, unknown>;
};
function RecordEditModal({
  target,
  markets,
  users,
  clients,
  warehouses,
  close,
  save,
}: {
  target: EditableRecord;
  markets: Market[];
  users: AppUser[];
  clients: Client[];
  warehouses: Warehouse[];
  close: () => void;
  save: (
    record: Record<string, unknown>,
    photo: File | null,
  ) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<Record<string, unknown>>(() => ({
    ...target.record,
    promoterId: target.record.promoterId || target.record.actorId,
    password: "",
  }));
  const [photo, setPhoto] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (key: string, value: unknown) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const textField = (key: string, label: string, type = "text") => (
    <Field key={key} label={label}>
      <Input
        type={type}
        value={String(draft[key] ?? "")}
        onChange={(value) =>
          set(key, type === "number" ? Number(value) : value)
        }
      />
    </Field>
  );
  const select = (
    key: string,
    label: string,
    items: { value: string; label: string }[],
  ) => (
    <SelectField
      key={key}
      label={label}
      value={String(draft[key] || "")}
      onChange={(value) => set(key, value)}
      items={items}
    />
  );
  const status = select("status", "Estado", [
    { value: "ACTIVO", label: "ACTIVO" },
    { value: "INACTIVO", label: "INACTIVO" },
  ]);
  const market = select(
    "marketId",
    "Mercado",
    markets.map((x) => ({ value: x.id, label: x.name })),
  );
  const promoter = select(
    "promoterId",
    "Promotor",
    users
      .filter((x) => isPromoterRole(x.role))
      .map((x) => ({ value: x.id, label: x.name })),
  );
  const date = (
    <Field label="Fecha y hora">
      <input
        className="input"
        type="datetime-local"
        value={
          draft.date
            ? new Date(
                new Date(String(draft.date)).getTime() -
                  new Date(String(draft.date)).getTimezoneOffset() * 60000,
              )
                .toISOString()
                .slice(0, 16)
            : ""
        }
        onChange={(e) => {
          if (e.target.value)
            set("date", new Date(e.target.value).toISOString());
        }}
      />
    </Field>
  );
  return (
    <Modal
      title="Editar registro"
      detail={`Código: ${target.record.id}. Los cambios se guardan al confirmar.`}
      close={close}
    >
      <div className="form-grid">
        {target.collection === "markets" && (
          <>
            {textField("name", "Nombre")}
            {textField("region", "Región")}
            {textField("department", "Departamento")}
            {textField("province", "Provincia")}
            {textField("district", "Distrito")}
            {select("warehouseId", "Almacén", [
              { value: "", label: "Sin almacén" },
              ...warehouses
                .filter((warehouse) => warehouse.status === "ACTIVO")
                .map((warehouse) => ({
                  value: warehouse.id,
                  label: warehouse.name,
                })),
            ])}
            {status}
          </>
        )}
        {target.collection === "users" && (
          <>
            {textField("dni", "DNI")}
            {textField("name", "Nombre completo")}
            <SelectField
              label="Rol"
              value={String(draft.role || "")}
              onChange={(value) =>
                setDraft((current) => ({
                  ...current,
                  role: value,
                  roleLabel: value,
                  ...(isZoneManagerRole(value as Role)
                    ? { clientId: undefined }
                    : value === "CLIENTE"
                      ? { marketId: undefined }
                      : { marketId: undefined, clientId: undefined }),
                }))
              }
              items={[
                "PROMOTOR",
                ...selectablePromoterRoles,
                "COORDINADOR",
                "SUPERVISOR",
                "ANALISTA",
                "TRADE",
                "ADMIN",
                "CLIENTE",
              ].map((x) => ({ value: x, label: x }))}
            />
            {isZoneManagerRole(draft.role as Role) && market}
            {draft.role === "CLIENTE" &&
              select("clientId", "Cliente vinculado", [
                { value: "", label: "Seleccionar cliente" },
                ...clients
                  .filter((x) => x.status === "ACTIVO")
                  .map((x) => ({ value: x.id, label: x.name })),
              ])}
            {status}
            {textField(
              "password",
              "Nueva clave (vacío conserva la actual)",
              "password",
            )}
            <p className="modal-hint">
              Los usuarios con historial operativo se desactivan en lugar de eliminarse.
            </p>
          </>
        )}
        {target.collection === "attendance" && (
          <>
            {market}
            {select(
              "clientId",
              "Cliente",
              clients
                .filter((x) => x.marketId === draft.marketId)
                .map((x) => ({ value: x.id, label: x.name })),
            )}
            {promoter}
            {select("type", "Evento", [
              { value: "ENTRADA", label: "Entrada" },
              { value: "SALIDA", label: "Salida" },
            ])}
            {date}
            <PhotoField
              label="Reemplazar evidencia"
              hint="Opcional; conserva la fotografía actual si no adjuntas otra."
              file={photo}
              setFile={setPhoto}
            />
          </>
        )}
        {target.collection === "movements" && (
          <>
            {market}
            {promoter}
            {select(
              "actorId",
              "Responsable",
              users.map((x) => ({ value: x.id, label: x.name })),
            )}
            {textField("quantity", "Cantidad", "number")}
            {date}
            {String(draft.kind).includes("CANJE") && (
              <SelectField
                label="Producto"
                value={String(draft.canjeProductId || draft.itemId || "")}
                onChange={(value) => {
                  const product = canjeProducts.find((x) => x.id === value);
                  setDraft((current) => ({
                    ...current,
                    itemId: product ? "" : value,
                    canjeProductId: product?.id,
                    canjeProductLabel: product?.label,
                    canjeComponents: product?.components,
                  }));
                }}
                items={[
                  ...redemptionItems.map((x) => ({
                    value: x.id,
                    label: x.label,
                  })),
                  ...canjeProducts.map((x) => ({
                    value: x.id,
                    label: x.label,
                  })),
                ]}
              />
            )}
          </>
        )}
      </div>
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>
          Cancelar
        </Btn>
        <Btn
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            const actor = users.find((x) => x.id === draft.actorId);
            const ok = await save(
              {
                ...draft,
                ...(target.collection === "users"
                  ? { roleLabel: draft.role }
                  : {}),
                ...(actor ? { actorName: actor.name } : {}),
              },
              photo,
            );
            setSaving(false);
            if (ok) close();
          }}
        >
          {saving ? "Guardando..." : "Guardar cambios"}
        </Btn>
      </div>
    </Modal>
  );
}

function NewUserModal({
  markets,
  clients,
  onSave,
  close,
}: {
  markets: { value: string; label: string }[];
  clients: Client[];
  onSave: (user: AppUser) => Promise<boolean>;
  close: () => void;
}) {
  const [dni, setDni] = useState("");
  const [name, setName] = useState("");
  const [marketId, setMarketId] = useState("");
  const [clientId, setClientId] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("PROMOTOR ROTATIVO");
  const canSave =
    dni.length === 8 &&
    Boolean(name.trim()) &&
    password.length >= 3 &&
    (!isZoneManagerRole(role) || Boolean(marketId)) &&
    (role !== "CLIENTE" || Boolean(clientId));
  // Evita el doble clic y muestra que se está guardando mientras responde el servidor.
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    const saved = await onSave({
      id: `USR-${crypto.randomUUID()}`,
      dni,
      name: name.trim(),
      role,
      roleLabel: role,
      marketId: isZoneManagerRole(role) ? marketId : undefined,
      clientId: role === "CLIENTE" ? clientId : undefined,
      password,
      status: "ACTIVO",
    }).finally(() => setSaving(false));
    if (saved) close();
  };
  return (
    <Modal
      title="Crear usuario"
      detail="Define su acceso y rol. El stock se administra exclusivamente desde Almacén."
      close={close}
    >
      <div className="form-grid">
        <Field label="DNI *">
          <Input
            value={dni}
            onChange={(value) => setDni(value.replace(/\D/g, ""))}
            maxLength={8}
            testId="input-new-user-dni"
          />
        </Field>
        <Field label="Nombre completo *">
          <Input value={name} onChange={setName} testId="input-new-user-name" />
        </Field>
        <SelectField
          label="Rol *"
          value={role}
          onChange={(value) => setRole(value as Role)}
          items={[
            "PROMOTOR",
            ...selectablePromoterRoles,
            "COORDINADOR",
            "SUPERVISOR",
            "ANALISTA",
            "TRADE",
            "ADMIN",
            "CLIENTE",
          ].map((value) => ({ value, label: value }))}
        />
        {isZoneManagerRole(role) && (
          <SelectField
            label="Mercado asignado *"
            value={marketId}
            onChange={setMarketId}
            items={markets}
          />
        )}
        {role === "CLIENTE" && (
          <SelectField
            label="Cliente vinculado *"
            value={clientId}
            onChange={setClientId}
            items={clients
              .filter((client) => client.status === "ACTIVO")
              .map((client) => ({
                value: client.id,
                label: `${client.code} · ${client.name}`,
              }))}
            placeholder="Seleccionar cliente"
          />
        )}
        <Field label="Clave temporal *">
          <Input
            value={password}
            onChange={(value) => setPassword(value)}
            type="password"
            testId="input-new-user-password"
          />
          <small>Debe tener al menos 3 caracteres.</small>
        </Field>
      </div>
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>
          Cancelar
        </Btn>
        <Btn disabled={!canSave || saving} onClick={save} testId="button-create-user">
          {saving ? "Guardando..." : "Crear usuario"}
        </Btn>
      </div>
    </Modal>
  );
}
function NewMarketModal({
  onSave,
  close,
}: {
  onSave: (market: Market) => Promise<boolean>;
  close: () => void;
}) {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState("");
  useEffect(() => {
    void fetch("/api/app-storage/warehouses")
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.message || "No se pudieron cargar los almacenes.");
        setWarehouses((Array.isArray(payload.warehouses) ? payload.warehouses : []).filter((warehouse: Warehouse) => warehouse.status === "ACTIVO"));
      })
      .catch(() => setWarehouses([]));
  }, []);
  const [name, setName] = useState("");
  const [region, setRegion] = useState("");
  const [department, setDepartment] = useState("");
  const [province, setProvince] = useState("");
  const [district, setDistrict] = useState("");
  // Evita el doble clic y muestra que se está guardando mientras responde el servidor.
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (
      saving ||
      !name.trim() ||
      !department.trim() ||
      !province.trim() ||
      !district.trim() ||
      !warehouseId
    )
      return;
    setSaving(true);
    const saved = await onSave({
      id: `MKT-${crypto.randomUUID()}`,
      name: name.trim().toUpperCase(),
      region: region.trim().toUpperCase() || department.trim().toUpperCase(),
      department: department.trim().toUpperCase(),
      province: province.trim().toUpperCase(),
      district: district.trim().toUpperCase(),
      status: "ACTIVO",
      warehouseId: warehouseId || undefined,
    }).finally(() => setSaving(false));
    if (saved) close();
  };
  return (
    <Modal
      title="Crear mercado"
      detail="Ingresa manualmente un mercado para la campaña."
      close={close}
    >
      <div className="form-grid">
        <Field label="Nombre del mercado *">
          <Input
            value={name}
            onChange={setName}
            testId="input-new-market-name"
          />
        </Field>
        <Field label="Región">
          <Input
            value={region}
            onChange={setRegion}
            placeholder="LIMA"
            testId="input-new-market-region"
          />
        </Field>
        <Field label="Departamento *">
          <Input
            value={department}
            onChange={setDepartment}
            testId="input-new-market-department"
          />
        </Field>
        <Field label="Provincia *">
          <Input
            value={province}
            onChange={setProvince}
            testId="input-new-market-province"
          />
        </Field>
        <Field label="Distrito *">
          <Input
            value={district}
            onChange={setDistrict}
            testId="input-new-market-district"
          />
        </Field>
        <SelectField
          label="Almacén *"
          value={warehouseId}
          onChange={setWarehouseId}
          items={warehouses.map((warehouse) => ({ value: warehouse.id, label: warehouse.name }))}
          placeholder="Seleccionar almacén"
        />
      </div>
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>
          Cancelar
        </Btn>
        <Btn disabled={saving} onClick={save} testId="button-create-market">
          {saving ? "Guardando..." : "Guardar mercado"}
        </Btn>
      </div>
    </Modal>
  );
}
function WarehouseCatalog({
  notify,
  user,
  readOnly = false,
  allowedWarehouseIds,
}: {
  notify: (message: string, error?: boolean) => void;
  user: AppUser;
  readOnly?: boolean;
  allowedWarehouseIds?: string[];
}) {
  const [warehouses,setWarehouses]=useState<Warehouse[]>([]);
  const [modal,setModal]=useState(false);
  const [edit,setEdit]=useState<Warehouse|null>(null);
  const [recharge,setRecharge]=useState<Warehouse|null>(null);
  const [subtract,setSubtract]=useState<Warehouse|null>(null);
  const [tasting,setTasting]=useState<Warehouse|null>(null);
  const [warehouseSearch,setWarehouseSearch]=useState("");
  const [initialStockEdit,setInitialStockEdit]=useState<{warehouse:Warehouse;quantities:Partial<WarehouseStock>}|null>(null);
  const [regularizeOpen,setRegularizeOpen]=useState(false);
  const [regularizing,setRegularizing]=useState(false);
  const [septemberRegularizing,setSeptemberRegularizing]=useState(false);
  const [punoRegularizing,setPunoRegularizing]=useState(false);
  // Corrección masiva: versiones Nuevas registradas con Batea que nunca se descontó → su versión Antigua.
  const [bateaFixOpen,setBateaFixOpen]=useState(false);
  const [bateaFixPrograms,setBateaFixPrograms]=useState<string[]>(["EXCEPCIONAL_BATEAS"]);
  const [bateaFixLoading,setBateaFixLoading]=useState(false);
  const [bateaFixResult,setBateaFixResult]=useState<{apply:boolean;found:number;corrected:number;skipped:number;sales:Array<Record<string,any>>}|null>(null);
  const runBateaFix=async(apply:boolean)=>{
    if(readOnly)return;
    if(apply&&!window.confirm("Se pasarán las ventas listadas a su versión Antigua: se devuelve al Almacén lo que descontaron y se descuenta el canje de la Antigua. ¿Continuar?"))return;
    setBateaFixLoading(true);
    try{
      const r=await fetch("/api/app-storage/warehouses/regularize-nueva-sin-batea",{method:"POST",headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)},body:JSON.stringify({apply,programs:bateaFixPrograms})});
      const text=await r.text();let p:any={};
      try{p=text?JSON.parse(text):{};}catch{p={message:text};}
      if(!r.ok)throw new Error(p.message||`Error HTTP ${r.status} al corregir las ventas.`);
      setBateaFixResult(p);
      if(apply){await load();notify(`${p.corrected||0} venta(s) pasaron a la versión Antigua.${p.skipped?` ${p.skipped} omitida(s): revisa el detalle.`:""}`,Boolean(p.skipped));}
    }catch(e){notify(e instanceof Error?e.message:"No se pudieron corregir las ventas.",true);}
    finally{setBateaFixLoading(false);}
  };
  const [regularizeResult,setRegularizeResult]=useState("");
  const visibleWarehouses = allowedWarehouseIds?.length
    ? warehouses.filter((warehouse) => allowedWarehouseIds.includes(warehouse.id))
    : warehouses;
  const shownWarehouses = visibleWarehouses.filter((warehouse) =>
    matchesTableSearch(warehouseSearch, [warehouse.name, warehouse.id, warehouse.region, warehouse.department, warehouse.province, warehouse.district, warehouse.status]),
  );

  const load=async()=>{
    try{
      const r=await fetch("/api/app-storage/warehouses");
      const p=await r.json();
      if(!r.ok)throw new Error(p.message||"No se pudieron cargar los almacenes.");
      setWarehouses(Array.isArray(p.warehouses)?p.warehouses:[]);
    }catch(e){
      notify(e instanceof Error?e.message:"No se pudieron cargar los almacenes.",true);
    }
  };
  useEffect(()=>{void load();},[]);

  const exportWarehouses=()=>{
    downloadCsv(
      `almacenes-${new Date().toISOString().slice(0,10)}.csv`,
      ["Almacén","Región","Departamento","Provincia","Distrito","Estado","Panetón 900 g","Panetón 85 g","Avena","Batea","Mandil","Spaghetti","Leche","Todinnito (canje)","Gorro","Polo","Chaleco"],
      visibleWarehouses.map((w)=>[
        w.name,w.region,w.department,w.province,w.district,w.status,
        w.stock?.PANETON_900G||0,w.stock?.PANETON_85G||0,w.stock?.AVENA||0,
        w.stock?.BATEA||0,w.stock?.MANDIL||0,w.stock?.SPAGHETTI||0,
        w.stock?.LECHE||0,w.stock?.TODINNITO_CANJE||0,w.stock?.GORRO||0,w.stock?.POLO||0,w.stock?.CHALECO||0,
      ]),
    );
    notify("Almacenes descargados");
  };

  const save=async(warehouse:Warehouse,quiet=false)=>{
    if(readOnly)return false;
    try{
      const r=await fetch("/api/app-storage/warehouses",{method:"POST",headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)},body:JSON.stringify({warehouse})});
      const p=await r.json();
      if(!r.ok)throw new Error(p.message||"No se pudo guardar el almacén.");
      if(!quiet){await load();notify("Almacén actualizado.");}
      return true;
    }catch(e){
      if(!quiet)notify(e instanceof Error?e.message:"No se pudo guardar el almacén.",true);
      return false;
    }
  };
  const loadStock=async(warehouse:Warehouse,quantities:Partial<WarehouseStock>,initial=false,quiet=false)=>{
    if(readOnly)return false;
    try{
      const r=await fetch(`/api/app-storage/warehouses/${encodeURIComponent(warehouse.id)}/recharge`,{method:"POST",headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)},body:JSON.stringify({quantities,initial})});
      const p=await r.json();
      if(!r.ok)throw new Error(p.message||"No se pudo cargar el stock.");
      if(!quiet){await load();notify(initial?"Stock inicial cargado.":"Elementos de canje agregados al almacén.");}
      return true;
    }catch(e){
      if(!quiet)notify(e instanceof Error?e.message:"No se pudo cargar el stock.",true);
      return false;
    }
  };
  const openInitialStock=async(warehouse:Warehouse)=>{
    if(readOnly)return;
    try{
      const r=await fetch(`/api/app-storage/warehouses/${encodeURIComponent(warehouse.id)}/initial-stock`,{
        headers:{"x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)},
      });
      const p=await r.json();
      if(!r.ok)throw new Error(p.message||"No se pudo consultar el stock inicial.");
      setInitialStockEdit({warehouse,quantities:p.quantities||{}});
    }catch(e){
      notify(e instanceof Error?e.message:"No se pudo consultar el stock inicial.",true);
    }
  };
  const saveInitialStock=async(warehouse:Warehouse,quantities:Partial<WarehouseStock>,note:string)=>{
    if(readOnly)return false;
    try{
      const r=await fetch(`/api/app-storage/warehouses/${encodeURIComponent(warehouse.id)}/initial-stock`,{
        method:"PUT",
        headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)},
        body:JSON.stringify({quantities,note}),
      });
      const p=await r.json();
      if(!r.ok)throw new Error(p.message||"No se pudo modificar el stock inicial.");
      await load();
      notify("Stock inicial corregido correctamente.");
      return true;
    }catch(e){
      notify(e instanceof Error?e.message:"No se pudo modificar el stock inicial.",true);
      return false;
    }
  };
  const subtractStock=async(warehouse:Warehouse,quantities:Partial<WarehouseStock>,note:string)=>{
    if(readOnly)return false;
    try{
      const r=await fetch(`/api/app-storage/warehouses/${encodeURIComponent(warehouse.id)}/subtract-stock`,{
        method:"POST",
        headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)},
        body:JSON.stringify({quantities,note}),
      });
      const p=await r.json();
      if(!r.ok)throw new Error(p.message||"No se pudo restar el stock.");
      await load();
      notify("Stock corregido correctamente.");
      return true;
    }catch(e){
      notify(e instanceof Error?e.message:"No se pudo restar el stock.",true);
      return false;
    }
  };
  const remove=async(warehouse:Warehouse)=>{
    if(readOnly)return;
    const status=warehouse.status==="ACTIVO"?"INACTIVO":"ACTIVO";
    if(!window.confirm(`¿${status==="INACTIVO"?"Inhabilitar":"Habilitar"} el almacén ${warehouse.name}? Se conservará su historial y stock.`))return;
    try{
      const r=await fetch("/api/app-storage/warehouses",{method:"POST",headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)},body:JSON.stringify({warehouse:{...warehouse,status}})});
      const p=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(p.message||"No se pudo cambiar el estado.");
      await load();
      notify("Estado del almacén actualizado.");
    }catch(e){notify(e instanceof Error?e.message:"No se pudo cambiar el estado.",true);}
  };
  const importFile=async(file:File)=>{
    if(readOnly)return;
    try{
      const records=await parseImportRecords(file);
      const existingByName=new Map(warehouses.map(w=>[normalizeCsvHeader(w.name),w]));
      let count=0,updated=0,created=0;
      for(const record of records){
        const name=csvField(record,["nombredealmacen","nombrealmacen","almacen","nombre"]);
        if(!name)continue;
        const number=(keys:string[])=>Math.max(0,Math.floor(Number(csvField(record,keys).replace(",", "."))||0));
        const existing=existingByName.get(normalizeCsvHeader(name));
        const warehouse:Warehouse={id:existing?.id||csvField(record,["id","codigo","idalmacen"])||`ALM-${Date.now()}-${count+1}`,name:name.toUpperCase(),region:csvField(record,["region"]).toUpperCase(),department:csvField(record,["departamento"]).toUpperCase(),province:csvField(record,["provincia"]).toUpperCase(),district:csvField(record,["distrito"]).toUpperCase(),status:csvStatus(csvField(record,["estado","status"])),marketIds:existing?.marketIds||[],stock:existing?.stock||{},updatedAt:new Date().toISOString()};
        if(!warehouse.region||!warehouse.department||!warehouse.province||!warehouse.district)throw new Error(`Completa ubicación para ${name}.`);
        const ok=await save(warehouse,true);
        if(!ok)throw new Error(`No se pudo importar ${name}.`);
        const quantities={PANETON_900G:number(["paneton900gr","paneton900g","paneton900"]),PANETON_85G:number(["paneton85gr","paneton85g","paneton85"]),AVENA:number(["avena"]),BATEA:number(["batea"]),MANDIL:number(["mandil"]),SPAGHETTI:number(["spaghetti","espagueti"]),LECHE:number(["leche","botellasleche","botellasdeleche"]),TODINNITO_CANJE:number(["todinnitocanje","todinnito"]),GORRO:number(["gorro","gorrotodinno"]),POLO:number(["polo","polotodinno"]),CHALECO:number(["chaleco","chalecotodinno"])};
        if(existing){
          const r=await fetch(`/api/app-storage/warehouses/${encodeURIComponent(warehouse.id)}/import-stock`,{method:"PUT",headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)},body:JSON.stringify({quantities})});
          const p=await r.json();
          if(!r.ok)throw new Error(p.message||`No se pudo actualizar stock de ${name}.`);
          updated++;
        }else if(Object.values(quantities).some(v=>v>0)){
          const stockOk=await loadStock(warehouse,quantities,true,true);
          if(!stockOk)throw new Error(`No se pudo cargar stock de ${name}.`);
          created++;
        }else created++;
        existingByName.set(normalizeCsvHeader(name),warehouse);
        count++;
      }
      if(!count)throw new Error("No se encontraron almacenes válidos.");
      await load();
      notify(`${count} almacén(es) procesado(s): ${updated} actualizado(s) y ${created} nuevo(s).`);
    }catch(e){
      notify(e instanceof Error?e.message:"No se pudo importar el archivo.",true);
    }
  };
  const example=()=>downloadCsv("ejemplo-importacion-almacenes.csv",["Nombre de Almacén","Región","Departamento","Provincia","Distrito","Estado","Panetón 900 g","Panetón 85 g","Avena","Batea","Mandil","Spaghetti"],[["HUARAZ","CENTRO","ANCASH","HUARAZ","HUARAZ","ACTIVO",18,200,240,0,0,200]]);
  const regularize=async()=>{
    if(readOnly)return;
    setRegularizing(true);setRegularizeResult("Procesando consumos históricos...");
    try{
      const r=await fetch("/api/app-storage/warehouses/regularize-history",{method:"POST",headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)}});
      const text=await r.text();let p:any={};
      try{p=text?JSON.parse(text):{};}catch{p={message:text};}
      if(!r.ok)throw new Error(p.message||`Error HTTP ${r.status} al regularizar.`);
      await load();
      const message=`Regularización completada: ${p.suppliesProcessed||0} abastecimientos incorporados, ${p.canjesProcessed||0} canjes y ${p.tastingsProcessed||0} degustaciones descontados. ${p.skipped||0} omitidos.`;
      setRegularizeResult(message);notify(message);
    }catch(e){
      const message=e instanceof Error?e.message:"No se pudo regularizar el stock.";
      setRegularizeResult(`ERROR: ${message}`);notify(message,true);
    }finally{setRegularizing(false);}
  };
  const regularizePunoWithoutCanje=async()=>{
    if(readOnly)return;
    const confirmed=window.confirm("Se quitarán TODOS los canjes (Avena, Spaghetti, Mandil y Batea) de las ventas de Juliaca y Puno desde el inicio del app, y se devolverá al Almacén del que salieron. Las ventas y los productos vendidos se conservan. ¿Continuar?");
    if(!confirmed)return;
    setPunoRegularizing(true);
    try{
      const r=await fetch("/api/app-storage/warehouses/regularize-puno-without-canje",{method:"POST",headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)}});
      const text=await r.text();let p:any={};
      try{p=text?JSON.parse(text):{};}catch{p={message:text};}
      if(!r.ok)throw new Error(p.message||`Error HTTP ${r.status} al regularizar Juliaca y Puno.`);
      await load();
      notify(`${p.salesRegularized||0} venta(s) de Juliaca y Puno quedaron sin canje. ${p.restoredItems||0} movimiento(s) de stock fueron devueltos al Almacén.`);
    }catch(e){
      notify(e instanceof Error?e.message:"No se pudieron regularizar las ventas de Juliaca y Puno.",true);
    }finally{setPunoRegularizing(false);}
  };
  const regularizeSeptemberClosures=async()=>{
    if(readOnly)return;
    const confirmed=window.confirm("Se regularizarán únicamente los cierres del 14 al 30 de septiembre de 2026 que tengan consumo 0. Cada cierre recibirá 1 Panetón 900 g y se descontará 1 unidad del Almacén correspondiente. ¿Continuar?");
    if(!confirmed)return;
    setSeptemberRegularizing(true);
    try{
      const r=await fetch("/api/app-storage/warehouses/regularize-september-zero-closures",{method:"POST",headers:{"Content-Type":"application/json","x-admin-dni":user.dni,"x-admin-key":sessionAdminKey(user)}});
      const text=await r.text();let p:any={};
      try{p=text?JSON.parse(text):{};}catch{p={message:text};}
      if(!r.ok)throw new Error(p.message||`Error HTTP ${r.status} al regularizar cierres.`);
      await load();
      const warehouseSummary=Object.entries(p.byWarehouse||{}).map(([name,count])=>`${name}: ${count}`).join(" · ");
      notify(`${p.regularized||0} cierre(s) regularizado(s) con 1 Panetón 900 g y 80 contactos.${warehouseSummary?` Descuento por almacén: ${warehouseSummary}.`:""}`);
    }catch(e){
      notify(e instanceof Error?e.message:"No se pudieron regularizar los cierres de septiembre.",true);
    }finally{setSeptemberRegularizing(false);}
  };

  return (
    <section className="panel">
      <div className="panel-header wh-header">
        <div>
          <h2>Almacén</h2>
          <p>{readOnly ? "Consulta de stock de almacenes. Este perfil no puede abastecer ni modificar." : "Administra cada almacén, sus datos y el saldo disponible. Lo que agregas con «Agregar elementos de canje» se suma al stock actual."}</p>
        </div>
        <div className="panel-actions">
          <Btn variant="outline" onClick={exportWarehouses}><Download /> Descargar</Btn>
          {!readOnly && (
            <>
              <CsvImportButton label="Importar almacenes" onImport={importFile} testId="button-import-warehouses"/>
              <CsvExampleButton onDownload={example} testId="button-example-warehouses"/>
              <Btn onClick={()=>setModal(true)}><Plus/> Nuevo almacén</Btn>
              <Btn variant="outline" disabled={punoRegularizing} onClick={()=>void regularizePunoWithoutCanje()} testId="button-regularize-juliaca-puno">{punoRegularizing?"Procesando...":"Quitar canjes Juliaca y Puno"}</Btn>
              <Btn variant="outline" onClick={()=>{setBateaFixResult(null);setBateaFixOpen(true);void runBateaFix(false);}} testId="button-fix-nueva-sin-batea">Nueva sin Batea → Antigua</Btn>
            </>
          )}
        </div>
      </div>
      {bateaFixOpen && (
        <Modal
          title="Versión Nueva sin Batea → versión Antigua"
          detail="Ventas registradas con Batea que nunca se descontó del Almacén. Se pasan a su versión Antigua según las planchas vendidas."
          close={() => setBateaFixOpen(false)}
          className="modal-wide"
        >
          <div className="dyn-checks" data-testid="batea-fix-programs">
            {([["EXCEPCIONAL_BATEAS","Tradicional nueva → antigua"],["SOLO_AVENA","Solo Avena nueva → antigua"],["EXCEPCIONAL","Excepcional nueva → antigua"]] as const).map(([id,label])=>(
              <label key={id}>
                <input
                  type="checkbox"
                  checked={bateaFixPrograms.includes(id)}
                  onChange={(event)=>{setBateaFixResult(null);setBateaFixPrograms((current)=>event.target.checked?[...current,id]:current.filter((entry)=>entry!==id));}}
                />
                {label}
              </label>
            ))}
            <Btn variant="outline" disabled={bateaFixLoading||!bateaFixPrograms.length} onClick={()=>void runBateaFix(false)} testId="button-batea-fix-preview">
              <RefreshCw /> Ver ventas
            </Btn>
          </div>
          {bateaFixLoading && <p className="form-hint">Buscando ventas…</p>}
          {bateaFixResult && (
            <>
              <div className={`notice ${bateaFixResult.apply ? "notice-ok" : ""}`} data-testid="batea-fix-summary">
                <strong>
                  {bateaFixResult.apply
                    ? `${bateaFixResult.corrected} venta(s) corregidas${bateaFixResult.skipped ? ` · ${bateaFixResult.skipped} omitida(s)` : ""}`
                    : bateaFixResult.found
                      ? `${bateaFixResult.found} venta(s) por corregir`
                      : "No hay ventas por corregir"}
                </strong>
                {!bateaFixResult.apply && bateaFixResult.found > 0 && (
                  <p>Revisa el cambio de cada venta. Al aplicar, se devuelve al Almacén lo que descontaron y se descuenta el canje de la versión Antigua (si falta stock, esa venta se omite).</p>
                )}
              </div>
              {bateaFixResult.sales.length > 0 && (
                <div className="table-scroll">
                  <table className="data-table" data-testid="batea-fix-table">
                    <thead>
                      <tr><th>Venta</th><th>Fecha</th><th>Mercado</th><th>Planchas</th><th>Antes</th><th>Ahora</th><th>Estado</th></tr>
                    </thead>
                    <tbody>
                      {bateaFixResult.sales.map((row) => (
                        <tr key={String(row.id)}>
                          <td><small>{String(row.id)}</small></td>
                          <td>{row.date ? new Date(String(row.date)).toLocaleString("es-PE", { dateStyle: "short", timeStyle: "short" }) : ""}</td>
                          <td>{String(row.market || "")}</td>
                          <td>{String(row.planchas ?? "")}</td>
                          <td>{String(row.from)}: {String(row.before)}</td>
                          <td><strong>{String(row.to)}: {String(row.after)}</strong></td>
                          <td>{row.status === "OMITIDA" ? <span title={String(row.detail || "")}>Omitida · {String(row.detail || "")}</span> : row.status === "CORREGIDA" ? "Corregida" : "Por corregir"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="modal-actions">
                <Btn variant="outline" onClick={() => setBateaFixOpen(false)}>Cerrar</Btn>
                {!bateaFixResult.apply && bateaFixResult.found > 0 && (
                  <Btn disabled={bateaFixLoading || readOnly} onClick={() => void runBateaFix(true)} testId="button-batea-fix-apply">
                    <Check /> Pasar {bateaFixResult.found} venta(s) a la versión Antigua
                  </Btn>
                )}
              </div>
            </>
          )}
        </Modal>
      )}
      <div className="panel-body">
        {visibleWarehouses.length ? (
          <>
            <div className="wh-toolbar">
              <div className="wh-search">
                <Search />
                <Input value={warehouseSearch} onChange={setWarehouseSearch} placeholder="Buscar almacén, región o ciudad" testId="input-search-warehouses" />
              </div>
              <div className="wh-totals" data-testid="warehouse-totals">
                <span><strong>{shownWarehouses.length}</strong> almacenes</span>
                <span>Panetón 900 g <strong>{shownWarehouses.reduce((sum,w)=>sum+(Number(w.stock?.PANETON_900G)||0),0)}</strong></span>
                <span>Panetón 85 g <strong>{shownWarehouses.reduce((sum,w)=>sum+(Number(w.stock?.PANETON_85G)||0),0)}</strong></span>
                <span>Avena <strong>{shownWarehouses.reduce((sum,w)=>sum+(Number(w.stock?.AVENA)||0),0)}</strong></span>
              </div>
            </div>
            <div className="wh-grid">
              {shownWarehouses.map(w=>(
                <article className="wh-card" key={w.id} data-testid={`warehouse-card-${w.id}`}>
                  <header className="wh-card-head">
                    <div>
                      <strong>{w.name}</strong>
                      <small>{[w.region,w.department,w.province,w.district].filter(Boolean).join(" · ")}</small>
                    </div>
                    <span className="wh-head-badges">
                      
                      <StatusPill status={w.status}/>
                    </span>
                  </header>
                  <div className="wh-group">
                    <span className="wh-group-label">Panetones para degustación</span>
                    <div className="wh-tiles wh-tiles-main">
                      {([["PANETON_900G","900 g"],["PANETON_85G","85 g"]] as const).map(([id,label])=>(
                        <div key={id} className={`wh-tile${(Number(w.stock?.[id])||0)===0?" is-empty":""}`}>
                          <span>Panetón {label}</span><strong>{Number(w.stock?.[id])||0}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="wh-group">
                    <span className="wh-group-label">Productos de canje</span>
                    <div className="wh-tiles">
                      {redemptionItemsForWarehouse(w).map(({id,label})=>(
                        <div key={id} className={`wh-tile wh-tile-sm${(Number(w.stock?.[id])||0)===0?" is-empty":""}`}>
                          <span>{label}</span><strong>{Number(w.stock?.[id])||0}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                  {!readOnly && (
                    <footer className="wh-actions">
                      <Btn className="wh-primary" onClick={()=>setRecharge(w)} testId={`button-recharge-${w.id}`}><Plus/> Agregar elementos de canje</Btn>
                      <Btn variant="outline" onClick={()=>setTasting(w)} testId={`button-tasting-${w.id}`}><PackageCheck/> Regularizar degustación</Btn>
                      <Btn variant="outline" onClick={()=>setSubtract(w)}><Minus/> Restar stock</Btn>
                      <Btn variant="outline" onClick={()=>void openInitialStock(w)}><Pencil/> Stock inicial</Btn>
                      <span className="wh-icon-actions">
                        <Btn variant="outline" className="wh-icon" title="Editar almacén" onClick={()=>setEdit(w)}><Pencil/></Btn>
                        <Btn variant="outline" className={w.status==="ACTIVO"?"wh-toggle wh-delete":"wh-toggle wh-enable"} title={w.status==="ACTIVO"?"Inhabilitar almacén":"Habilitar almacén"} onClick={()=>void remove(w)} testId={`button-toggle-warehouse-${w.id}`}>{w.status==="ACTIVO"?<><Ban/> Inhabilitar</>:<><CircleCheck/> Habilitar</>}</Btn>
                      </span>
                    </footer>
                  )}
                </article>
              ))}
            </div>
            {!shownWarehouses.length && <Empty title="Sin resultados" detail="Ningún almacén coincide con la búsqueda." />}
          </>
        ) : <Empty title="Sin almacenes" detail="No hay almacenes visibles para este perfil." />}
      </div>
      {!readOnly && modal&&<WarehouseCreateModal onSave={async(warehouse,quantities)=>{const saved=await save(warehouse,true);if(!saved)return false;const hasStock=Object.values(quantities).some(v=>Number(v)>0);if(hasStock){const stockSaved=await loadStock(warehouse,quantities,true,true);if(!stockSaved)return false;}void load();notify(hasStock?"Almacén y stock inicial guardados.":"Almacén guardado.");return true;}} close={()=>setModal(false)}/>}
      {!readOnly && edit&&<WarehouseEditModal warehouse={edit} onSave={async w=>{const ok=await save(w);if(ok)setEdit(null);return ok;}} close={()=>setEdit(null)}/>}
      {!readOnly && recharge&&<WarehouseRechargeModal warehouse={recharge} onSave={async(w,q)=>{const ok=await loadStock(w,q,false);if(ok)setRecharge(null);return ok;}} close={()=>setRecharge(null)}/>}
      {!readOnly && initialStockEdit&&<WarehouseInitialStockModal warehouse={initialStockEdit.warehouse} initialQuantities={initialStockEdit.quantities} onSave={async(w,q,note)=>{const ok=await saveInitialStock(w,q,note);if(ok)setInitialStockEdit(null);return ok;}} close={()=>setInitialStockEdit(null)}/>}
      {!readOnly && tasting&&<WarehouseTastingModal warehouse={tasting} user={user} onSaved={async()=>{await load();setTasting(null);notify("Degustación regularizada y stock del almacén ajustado.");}} notify={notify} close={()=>setTasting(null)}/>}
      {!readOnly && subtract&&<WarehouseSubtractModal warehouse={subtract} onSave={async(w,q,note)=>{const ok=await subtractStock(w,q,note);if(ok)setSubtract(null);return ok;}} close={()=>setSubtract(null)}/>}
      {!readOnly && regularizeOpen&&<Modal title="Regularizar consumos" detail="Descontará del Almacén los Canjes y Degustaciones históricos que todavía no tengan movimiento de almacén." close={()=>{if(!regularizing)setRegularizeOpen(false);}}><div className="notice"><strong>Esta operación no vuelve a descontar registros ya regularizados.</strong><p>Si existe un Mercado sin Almacén, stock insuficiente o un registro histórico incompleto, se mostrará el error y no se aplicarán descuentos parciales.</p>{regularizeResult&&<p><strong>{regularizeResult}</strong></p>}</div><div className="modal-actions"><Btn variant="outline" disabled={regularizing} onClick={()=>setRegularizeOpen(false)}>Cerrar</Btn><Btn disabled={regularizing} onClick={()=>void regularize()}>{regularizing?"Procesando...":"Confirmar regularización"}</Btn></div></Modal>}
    </section>
  );
}

const warehouseTransferItems: Array<[keyof WarehouseStock, string]> = [
  ["PANETON_900G", "Panetón 900 g"],
  ["PANETON_85G", "Panetón 85 g"],
  ["AVENA", "Avena"],
  ["BATEA", "Batea"],
  ["MANDIL", "Mandil"],
  ["SPAGHETTI", "Spaghetti"],
];

function WarehouseTransfersModule({
  user,
  notify,
}: {
  user: AppUser;
  notify: (message: string, error?: boolean) => void;
}) {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [transfers, setTransfers] = useState<WarehouseTransfer[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<WarehouseTransfer | null>(null);
  const [loading, setLoading] = useState(false);

  const authHeaders = () => ({
    "Content-Type": "application/json",
    "x-admin-dni": user.dni,
    "x-admin-key": sessionAdminKey(user),
  });

  const load = async () => {
    try {
      const [warehouseResponse, transferResponse] = await Promise.all([
        fetch("/api/app-storage/warehouses"),
        fetch("/api/app-storage/transfers", { headers: authHeaders() }),
      ]);
      const warehousePayload = await warehouseResponse.json();
      const transferPayload = await transferResponse.json();
      if (!warehouseResponse.ok)
        throw new Error(warehousePayload.message || "No se pudieron cargar los almacenes.");
      if (!transferResponse.ok)
        throw new Error(transferPayload.message || "No se pudieron cargar los traslados.");
      setWarehouses(
        (Array.isArray(warehousePayload.warehouses)
          ? warehousePayload.warehouses
          : []
        ).filter((warehouse: Warehouse) => warehouse.status === "ACTIVO"),
      );
      setTransfers(
        Array.isArray(transferPayload.transfers) ? transferPayload.transfers : [],
      );
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudieron cargar los traslados.",
        true,
      );
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const save = async (transfer: WarehouseTransfer) => {
    setLoading(true);
    try {
      const isEdit = Boolean(editing);
      const url = isEdit
        ? `/api/app-storage/transfers/${encodeURIComponent(editing!.id)}`
        : "/api/app-storage/transfers";
      const response = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: authHeaders(),
        body: JSON.stringify({ transfer }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(payload.message || "No se pudo guardar el traslado.");
      setModalOpen(false);
      setEditing(null);
      notify(isEdit ? "Traslado actualizado correctamente." : "Traslado registrado correctamente.");
      void load();
      return true;
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo guardar el traslado.",
        true,
      );
      return false;
    } finally {
      setLoading(false);
    }
  };

  const remove = async (transfer: WarehouseTransfer) => {
    if (
      !window.confirm(
        `¿Anular el traslado ${transfer.id}? El stock será revertido: volverá al almacén origen y se descontará del destino.`,
      )
    )
      return;
    setLoading(true);
    try {
      const response = await fetch(
        `/api/app-storage/transfers/${encodeURIComponent(transfer.id)}`,
        {
          method: "DELETE",
          headers: authHeaders(),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(payload.message || "No se pudo eliminar el traslado.");
      await load();
      notify("Traslado anulado y stock revertido correctamente.");
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo eliminar el traslado.",
        true,
      );
    } finally {
      setLoading(false);
    }
  };

  const transferText = (transfer: WarehouseTransfer) =>
    warehouseTransferItems
      .map(([itemId, label]) => {
        const quantity = Math.max(0, Number(transfer.items?.[itemId]) || 0);
        return quantity ? `${label}: ${quantity}` : "";
      })
      .filter(Boolean)
      .join(" · ");

  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h2>Traslados</h2>
          <p>
            Mueve stock entre almacenes y conserva el historial del movimiento.
          </p>
        </div>
        <div className="panel-actions">
          <Btn
            onClick={() => {
              setEditing(null);
              setModalOpen(true);
            }}
            disabled={warehouses.length < 2 || loading}
          >
            <Truck /> Trasladar stock
          </Btn>
        </div>
      </div>
      <div className="panel-body">
        {transfers.length ? (
          <div className="module-table-wrap">
            <div className="module-table">
              <div className="module-table-row module-table-header cols-7">
                <span>Fecha</span>
                <span>Origen</span>
                <span>Destino</span>
                <span>Productos</span>
                <span>Comentario</span>
                <span>Estado</span>
                <span>Acciones</span>
              </div>
              {transfers.map((transfer) => (
                <article className="module-table-row cols-7" key={transfer.id}>
                  <span>
                    <strong>{formatDate(transfer.date)}</strong>
                    <small>{transfer.id}</small>
                  </span>
                  <span>
                    <strong>{transfer.sourceWarehouseName || transfer.sourceWarehouseId}</strong>
                  </span>
                  <span>
                    <strong>{transfer.destinationWarehouseName || transfer.destinationWarehouseId}</strong>
                  </span>
                  <span>
                    <strong>{transferText(transfer) || "Sin productos"}</strong>
                  </span>
                  <span>{transfer.note || "—"}</span>
                  <span><StatusPill status={transfer.status === "ACTIVO" ? "ACTIVO" : "INACTIVO"} /></span>
                  <span className="module-table-actions">
                    {transfer.status === "ACTIVO" && (
                      <>
                        <Btn
                          variant="outline"
                          onClick={() => {
                            setEditing(transfer);
                            setModalOpen(true);
                          }}
                          disabled={loading}
                        >
                          <Pencil /> Editar
                        </Btn>
                        <Btn
                          variant="danger"
                          onClick={() => void remove(transfer)}
                          disabled={loading}
                        >
                          <Trash2 /> Eliminar
                        </Btn>
                      </>
                    )}
                  </span>
                </article>
              ))}
            </div>
          </div>
        ) : (
          <Empty
            title="Sin traslados"
            detail="Registra el primer movimiento de stock entre almacenes."
          />
        )}
      </div>
      {modalOpen && (
        <WarehouseTransferModal
          warehouses={warehouses}
          transfer={editing || undefined}
          loading={loading}
          onSave={save}
          close={() => {
            if (!loading) {
              setModalOpen(false);
              setEditing(null);
            }
          }}
        />
      )}
    </section>
  );
}

function WarehouseTransferModal({
  warehouses,
  transfer,
  loading,
  onSave,
  close,
}: {
  warehouses: Warehouse[];
  transfer?: WarehouseTransfer;
  loading: boolean;
  onSave: (transfer: WarehouseTransfer) => Promise<boolean>;
  close: () => void;
}) {
  const [sourceWarehouseId, setSourceWarehouseId] = useState(
    transfer?.sourceWarehouseId || "",
  );
  const [destinationWarehouseId, setDestinationWarehouseId] = useState(
    transfer?.destinationWarehouseId || "",
  );
  const [note, setNote] = useState(transfer?.note || "");
  const [date, setDate] = useState(
    transfer?.date
      ? new Date(transfer.date).toISOString().slice(0, 16)
      : new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString().slice(0, 16),
  );
  const [quantities, setQuantities] = useState<Record<string, string>>(
    Object.fromEntries(
      warehouseTransferItems.map(([itemId]) => [
        itemId,
        transfer?.items?.[itemId]
          ? String(transfer.items[itemId])
          : "",
      ]),
    ),
  );

  const source = warehouses.find((warehouse) => warehouse.id === sourceWarehouseId);
  const destination = warehouses.find(
    (warehouse) => warehouse.id === destinationWarehouseId,
  );

  const submit = async () => {
    if (!sourceWarehouseId || !destinationWarehouseId) return;
    if (sourceWarehouseId === destinationWarehouseId) return;
    const items = Object.fromEntries(
      warehouseTransferItems.map(([itemId]) => [
        itemId,
        Math.max(0, Math.floor(Number(quantities[itemId]) || 0)),
      ]),
    ) as Partial<WarehouseStock>;
    if (!Object.values(items).some((quantity) => Number(quantity) > 0)) return;
    await onSave({
      id: transfer?.id || "",
      sourceWarehouseId,
      destinationWarehouseId,
      items,
      note: note.trim(),
      status: "ACTIVO",
      date: new Date(date).toISOString(),
    });
  };

  return (
    <Modal
      title={transfer ? "Editar traslado" : "Trasladar stock"}
      detail={
        transfer
          ? "El traslado anterior será revertido antes de aplicar la corrección."
          : "El stock saldrá del almacén origen e ingresará al almacén destino."
      }
      close={close}
    >
      <div className="form-grid">
        <SelectField
          label="Almacén origen *"
          value={sourceWarehouseId}
          onChange={(value) => {
            setSourceWarehouseId(value);
            if (destinationWarehouseId === value) setDestinationWarehouseId("");
          }}
          items={warehouses.map((warehouse) => ({
            value: warehouse.id,
            label: warehouse.name,
          }))}
          placeholder="Seleccionar origen"
        />
        <SelectField
          label="Almacén destino *"
          value={destinationWarehouseId}
          onChange={setDestinationWarehouseId}
          items={warehouses
            .filter((warehouse) => warehouse.id !== sourceWarehouseId)
            .map((warehouse) => ({
              value: warehouse.id,
              label: warehouse.name,
            }))}
          placeholder="Seleccionar destino"
        />
        <Field label="Fecha y hora *">
          <Input type="datetime-local" value={date} onChange={setDate} />
        </Field>
        <Field label="Comentario">
          <Input
            value={note}
            onChange={setNote}
            placeholder="Motivo o referencia del traslado"
          />
        </Field>
        {warehouseTransferItems.map(([itemId, label]) => (
          <Field
            key={itemId}
            label={`${label} · disponible origen: ${Number(source?.stock?.[itemId]) || 0}`}
          >
            <Input
              type="number"
              min={0}
              step={1}
              value={quantities[itemId] || ""}
              onChange={(value) =>
                setQuantities((current) => ({ ...current, [itemId]: value }))
              }
            />
          </Field>
        ))}
      </div>
      {source && destination && (
        <div className="notice">
          <strong>{source.name} → {destination.name}</strong>
          <p>
            Al guardar se actualizarán ambos almacenes y se registrarán movimientos
            de salida y entrada vinculados a este traslado.
          </p>
        </div>
      )}
      <div className="modal-actions">
        <Btn variant="outline" onClick={close} disabled={loading}>
          Cancelar
        </Btn>
        <Btn onClick={() => void submit()} disabled={loading || !sourceWarehouseId || !destinationWarehouseId}>
          <CheckCircle2 /> {loading ? "Guardando..." : "Guardar traslado"}
        </Btn>
      </div>
    </Modal>
  );
}

// Regularizar degustación por Almacén: cuántos Panetones de 900 g y 85 g se
// usaron realmente en un período, frente a lo que declararon los promotores.
function WarehouseTastingModal({
  warehouse,
  user,
  onSaved,
  notify,
  close,
}: {
  warehouse: Warehouse;
  user: AppUser;
  onSaved: () => Promise<void>;
  notify: (message: string, error?: boolean) => void;
  close: () => void;
}) {
  const today = attendanceDay();
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  type Summary = {
    declared: Record<"PANETON_900G" | "PANETON_85G", number>;
    adjusted: Record<"PANETON_900G" | "PANETON_85G", number>;
    registered: Record<"PANETON_900G" | "PANETON_85G", number>;
    records: number;
    stock: Partial<WarehouseStock>;
    history: Array<{ id: string; itemId: string; quantity: number; date: string; reason: string; actorName: string }>;
  };
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);
  const [real900, setReal900] = useState("");
  const [real85, setReal85] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const headers = { "x-admin-dni": user.dni, "x-admin-key": sessionAdminKey(user) };
  useEffect(() => {
    if (!from || !to || from > to) return;
    let cancelled = false;
    setLoading(true);
    void fetch(`/api/app-storage/warehouses/${encodeURIComponent(warehouse.id)}/tasting-summary?from=${from}&to=${to}`, { headers })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.message || "No se pudo consultar la degustación.");
        if (cancelled) return;
        setSummary(payload);
        setReal900(String(payload.registered?.PANETON_900G ?? 0));
        setReal85(String(payload.registered?.PANETON_85G ?? 0));
      })
      .catch((error) => !cancelled && notify(error instanceof Error ? error.message : "No se pudo consultar la degustación.", true))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [from, to, warehouse.id]);
  const n900 = Number(real900);
  const n85 = Number(real85);
  const valid = Number.isInteger(n900) && n900 >= 0 && Number.isInteger(n85) && n85 >= 0;
  const diff900 = summary && valid ? n900 - summary.registered.PANETON_900G : 0;
  const diff85 = summary && valid ? n85 - summary.registered.PANETON_85G : 0;
  const stock900 = Number(summary?.stock?.PANETON_900G ?? warehouse.stock?.PANETON_900G) || 0;
  const stock85 = Number(summary?.stock?.PANETON_85G ?? warehouse.stock?.PANETON_85G) || 0;
  const stockOk = diff900 <= stock900 && diff85 <= stock85;
  const changed = diff900 !== 0 || diff85 !== 0;
  const canSave = Boolean(summary) && valid && stockOk && changed && note.trim().length > 0 && !saving && !loading;
  const rows: Array<["PANETON_900G" | "PANETON_85G", string, string, (v: string) => void, number, number]> = [
    ["PANETON_900G", "900 g", real900, setReal900, diff900, stock900],
    ["PANETON_85G", "85 g", real85, setReal85, diff85, stock85],
  ];
  const save = async () => {
    setSaving(true);
    try {
      const response = await fetch(`/api/app-storage/warehouses/${encodeURIComponent(warehouse.id)}/tasting-regularize`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ from, to, paneton900g: n900, paneton85g: n85, note: note.trim() }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "No se pudo regularizar la degustación.");
      await onSaved();
    } catch (error) {
      notify(error instanceof Error ? error.message : "No se pudo regularizar la degustación.", true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title="Regularizar degustación"
      detail={`${warehouse.name} · Indica cuántos Panetones se usaron realmente en degustación. El stock se ajusta solo por la diferencia.`}
      close={close}
    >
      <div className="form-grid">
        <Field label="Desde *">
          <input className="input" type="date" value={from} max={to || today} onChange={(event) => setFrom(event.target.value)} data-testid="input-tasting-from" />
        </Field>
        <Field label="Hasta *">
          <input className="input" type="date" value={to} min={from} max={today} onChange={(event) => setTo(event.target.value)} data-testid="input-tasting-to" />
        </Field>
      </div>
      <div className="wh-reg-table" data-testid="tasting-summary">
        <div className="wh-reg-row wh-reg-head">
          <span>Panetón</span><span>Declarado por promotores</span><span>Usado realmente</span><span>Ajuste de stock</span><span>Stock actual</span>
        </div>
        {rows.map(([id, label, valueText, setValue, diff, current]) => (
          <div className="wh-reg-row" key={id}>
            <span><strong>{label}</strong></span>
            <span>
              <strong>{loading || !summary ? "…" : summary.registered[id]}</strong>
              {summary && summary.adjusted[id] !== 0 && (
                <small>{summary.declared[id]} declarado {summary.adjusted[id] > 0 ? "+" : "−"} {Math.abs(summary.adjusted[id])} ya regularizado</small>
              )}
            </span>
            <span>
              <Input type="number" min={0} step={1} value={valueText} onChange={setValue} testId={`input-tasting-real-${id === "PANETON_900G" ? "900" : "85"}`} />
            </span>
            <span className={diff > 0 ? "wh-diff-out" : diff < 0 ? "wh-diff-in" : ""}>
              {!valid ? "—" : diff > 0 ? `Se descuentan ${diff}` : diff < 0 ? `Se devuelven ${-diff}` : "Sin cambio"}
            </span>
            <span>
              {current}
              {valid && diff !== 0 && <small> → {current - diff}</small>}
            </span>
          </div>
        ))}
      </div>
      {summary && (
        <p className="wh-reg-hint">
          {summary.records} registro(s) de degustación de promotores en el período. Lo declarado ya se descontó del almacén; aquí solo se corrige la diferencia.
        </p>
      )}
      {valid && !stockOk && (
        <div className="stock-warning">
          <PackageCheck /> No hay stock suficiente en el almacén para descontar esa diferencia.
        </div>
      )}
      <div className="form-grid">
        <Field label="Motivo de la regularización *" className="full-field">
          <textarea className="input textarea" value={note} onChange={(event) => setNote(event.target.value)} maxLength={300} rows={3}
            placeholder="Ej.: Conteo físico del almacén: se usaron 4 panetones de 900 g en degustación, los promotores declararon 2."
            data-testid="input-tasting-note" />
        </Field>
      </div>
      {summary && summary.history.length > 0 && (
        <div className="wh-reg-history">
          <span className="wh-group-label">Regularizaciones del período</span>
          {summary.history.slice(0, 6).map((item) => (
            <p key={item.id}>
              {formatDate(item.date)} · {item.itemId === "PANETON_85G" ? "85 g" : "900 g"}: {item.quantity < 0 ? `descontó ${-item.quantity}` : `devolvió ${item.quantity}`} · {item.actorName} · {item.reason}
            </p>
          ))}
        </div>
      )}
      <div className="modal-actions">
        <Btn variant="outline" disabled={saving} onClick={close}>Cancelar</Btn>
        <Btn disabled={!canSave} onClick={() => void save()} testId="button-save-tasting">
          {saving ? <RefreshCw className="spin" /> : <CheckCircle2 />}
          {saving ? "Guardando..." : "Guardar regularización"}
        </Btn>
      </div>
    </Modal>
  );
}
/**
 * Productos de canje que el almacén aún no muestra (ej. Mandil o Polo cuando sus mercados no están en
 * esa dinámica): se pueden agregar a mano para cargarles stock.
 */
function useExtraStockItems(base: [keyof WarehouseStock, string][]) {
  const [extra, setExtra] = useState<string[]>([]);
  const shown = new Set(base.map(([id]) => String(id)));
  const missing = redemptionItems.filter((item) => !shown.has(item.id) && !extra.includes(item.id));
  const items: [keyof WarehouseStock, string][] = [
    ...base,
    ...redemptionItems
      .filter((item) => extra.includes(item.id) && !shown.has(item.id))
      .map((item) => [item.id, item.label] as [keyof WarehouseStock, string]),
  ];
  const picker = missing.length ? (
    <Field label="Agregar otro producto de canje" className="full-field">
      <select
        className="input"
        value=""
        onChange={(event) => event.target.value && setExtra((current) => [...current, event.target.value])}
        data-testid="select-extra-stock-item"
      >
        <option value="">Elegir producto (ej. Mandil, Polo Todinno)…</option>
        {missing.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
    </Field>
  ) : null;
  return { items, picker };
}
function WarehouseCreateModal({onSave,close}:{onSave:(w:Warehouse,q:Partial<WarehouseStock>)=>Promise<boolean>;close:()=>void}){const [name,setName]=useState("");const [region,setRegion]=useState("");const [department,setDepartment]=useState("");const [province,setProvince]=useState("");const [district,setDistrict]=useState("");const {items,picker}=useExtraStockItems(warehouseStockItems({name,department,province,district}));const [q,setQ]=useState<Record<string,string>>({});const [saving,setSaving]=useState(false);const saveModal=async()=>{if(saving)return;if(!name.trim()||!region.trim()||!department.trim()||!province.trim()||!district.trim())return;const warehouse:Warehouse={id:`ALM-${crypto.randomUUID()}`,name:name.trim().toUpperCase(),region:region.trim().toUpperCase(),department:department.trim().toUpperCase(),province:province.trim().toUpperCase(),district:district.trim().toUpperCase(),status:"ACTIVO",marketIds:[],stock:{},updatedAt:new Date().toISOString()};const quantities=Object.fromEntries(items.map(([id])=>[id,Math.max(0,Math.floor(Number(q[id])||0))])) as Partial<WarehouseStock>;setSaving(true);try{if(await onSave(warehouse,quantities))close();}finally{setSaving(false);}};return <Modal title="Nuevo almacén" detail="Registra el almacén y su stock inicial." close={close}><div className="form-grid"><Field label="Nombre de Almacén *"><Input value={name} onChange={setName}/></Field><Field label="Región *"><Input value={region} onChange={setRegion}/></Field><Field label="Departamento *"><Input value={department} onChange={setDepartment}/></Field><Field label="Provincia *"><Input value={province} onChange={setProvince}/></Field><Field label="Distrito *"><Input value={district} onChange={setDistrict}/></Field>{items.map(([id,label])=><Field key={id} label={`Stock inicial - ${label}`}><Input type="number" min={0} step={1} value={q[id]||""} onChange={v=>setQ(x=>({...x,[id]:v}))}/></Field>)}{picker}</div><div className="modal-actions"><Btn variant="outline" onClick={close}>Cancelar</Btn><Btn disabled={saving} onClick={saveModal}>{saving?"Guardando...":"Guardar almacén"}</Btn></div></Modal>}
function WarehouseEditModal({warehouse,onSave,close}:{warehouse:Warehouse;onSave:(w:Warehouse)=>Promise<boolean>;close:()=>void}){const [name,setName]=useState(warehouse.name);const [region,setRegion]=useState(warehouse.region);const [department,setDepartment]=useState(warehouse.department);const [province,setProvince]=useState(warehouse.province);const [district,setDistrict]=useState(warehouse.district);const [status,setStatus]=useState<Status>(warehouse.status);return <Modal title="Editar almacén" detail={warehouse.name} close={close}><div className="form-grid"><Field label="Nombre de Almacén *"><Input value={name} onChange={setName}/></Field><Field label="Región *"><Input value={region} onChange={setRegion}/></Field><Field label="Departamento *"><Input value={department} onChange={setDepartment}/></Field><Field label="Provincia *"><Input value={province} onChange={setProvince}/></Field><Field label="Distrito *"><Input value={district} onChange={setDistrict}/></Field><SelectField label="Estado" value={status} onChange={v=>setStatus(v as Status)} items={[{value:"ACTIVO",label:"Activo"},{value:"INACTIVO",label:"Inactivo"}]}/></div><div className="modal-actions"><Btn variant="outline" onClick={close}>Cancelar</Btn><Btn onClick={()=>void onSave({...warehouse,name:name.trim().toUpperCase(),region:region.trim().toUpperCase(),department:department.trim().toUpperCase(),province:province.trim().toUpperCase(),district:district.trim().toUpperCase(),status,updatedAt:new Date().toISOString()})} testId="button-save-warehouse-edit">Guardar cambios</Btn></div></Modal>}
function WarehouseRechargeModal({warehouse,onSave,close}:{warehouse:Warehouse;onSave:(w:Warehouse,q:Partial<WarehouseStock>)=>Promise<boolean>;close:()=>void}){const {items,picker}=useExtraStockItems(warehouseStockItems(warehouse));const [q,setQ]=useState<Record<string,string>>({});return <Modal title="Agregar elementos de canje" detail={`${warehouse.name} · Las cantidades se sumarán al saldo actual de cada producto; los demás no cambian.`} close={close}><div className="form-grid">{items.map(([id,label])=><Field key={id} label={`${label} · actual: ${warehouse.stock?.[id]||0}`}><Input type="number" min={0} step={1} value={q[id]||""} onChange={v=>setQ(x=>({...x,[id]:v}))} testId={`input-recharge-${String(id).toLowerCase()}`}/></Field>)}{picker}</div><div className="modal-actions"><Btn variant="outline" onClick={close}>Cancelar</Btn><Btn testId="button-recharge-save" onClick={async()=>{const quantities=Object.fromEntries(items.map(([id])=>[id,Math.max(0,Math.floor(Number(q[id])||0))])) as Partial<WarehouseStock>;if(!Object.values(quantities).some(v=>Number(v)>0))return;await onSave(warehouse,quantities);}}><Plus/> Agregar</Btn></div></Modal>}

function WarehouseInitialStockModal({warehouse,initialQuantities,onSave,close}:{warehouse:Warehouse;initialQuantities:Partial<WarehouseStock>;onSave:(w:Warehouse,q:Partial<WarehouseStock>,note:string)=>Promise<boolean>;close:()=>void}){const {items,picker}=useExtraStockItems(warehouseStockItems(warehouse));const [q,setQ]=useState<Record<string,string>>(()=>Object.fromEntries(items.map(([id])=>[id,String(Math.max(0,Number(initialQuantities[id])||0))])));const [note,setNote]=useState("");const [saving,setSaving]=useState(false);const quantities=Object.fromEntries(items.map(([id])=>[id,Math.max(0,Math.floor(Number(q[id])||0))])) as Partial<WarehouseStock>;const changed=items.some(([id])=>(Number(quantities[id])||0)!==(Number(initialQuantities[id])||0));return <Modal title="Modificar stock inicial" detail={`${warehouse.name} · Corrige únicamente las cantidades con las que inició el almacén.`} close={close}><div className="notice"><strong>Se conservarán ventas, canjes, degustaciones, recargas, traslados y demás movimientos.</strong><p>El saldo actual se ajustará solo por la diferencia entre el stock inicial anterior y el nuevo. La corrección quedará registrada para futuras regularizaciones.</p></div><div className="form-grid">{items.map(([id,label])=><Field key={id} label={`${label} · inicial actual: ${Number(initialQuantities[id])||0}`}><Input type="number" min={0} step={1} value={q[id]||"0"} onChange={v=>setQ(x=>({...x,[id]:v}))}/></Field>)}{picker}<Field label="Motivo de la corrección *" className="full-field"><textarea className="input textarea" value={note} onChange={e=>setNote(e.target.value)} maxLength={300} rows={3} placeholder="Ej.: El stock inicial de Avena fue registrado como 500 y debía ser 450."/></Field></div><div className="modal-actions"><Btn variant="outline" disabled={saving} onClick={close}>Cancelar</Btn><Btn disabled={!changed||!note.trim()||saving} onClick={async()=>{setSaving(true);try{await onSave(warehouse,quantities,note.trim());}finally{setSaving(false);}}}><Pencil/> {saving?"Guardando...":"Guardar stock inicial"}</Btn></div></Modal>}

function WarehouseSubtractModal({warehouse,onSave,close}:{warehouse:Warehouse;onSave:(w:Warehouse,q:Partial<WarehouseStock>,note:string)=>Promise<boolean>;close:()=>void}){const items:[keyof WarehouseStock,string][]=warehouseStockItems(warehouse);const [q,setQ]=useState<Record<string,string>>({});const [note,setNote]=useState("");const [saving,setSaving]=useState(false);const quantities=Object.fromEntries(items.map(([id])=>[id,Math.max(0,Math.floor(Number(q[id])||0))])) as Partial<WarehouseStock>;const hasQuantity=Object.values(quantities).some(v=>Number(v)>0);const exceedsStock=items.some(([id])=>(Number(quantities[id])||0)>(Number(warehouse.stock?.[id])||0));return <Modal title="Restar stock" detail={`${warehouse.name} · Corrección manual del saldo disponible.`} close={close}><div className="notice"><strong>Esta acción no elimina movimientos históricos.</strong><p>Solo corrige el saldo actual y deja trazabilidad del ajuste. Nunca permitirá que el stock quede negativo.</p></div><div className="form-grid">{items.map(([id,label])=><Field key={id} label={`${label} · actual: ${warehouse.stock?.[id]||0}`}><Input type="number" min={0} max={Number(warehouse.stock?.[id])||0} step={1} value={q[id]||""} onChange={v=>setQ(x=>({...x,[id]:v}))}/></Field>)}<Field label="Motivo del ajuste *" className="full-field"><textarea className="input textarea" value={note} onChange={e=>setNote(e.target.value)} maxLength={300} rows={3} placeholder="Ej.: Se ingresaron 20 unidades de más por error."/></Field></div>{exceedsStock&&<p className="modal-error">No puedes restar una cantidad mayor al stock disponible.</p>}<div className="modal-actions"><Btn variant="outline" disabled={saving} onClick={close}>Cancelar</Btn><Btn disabled={!hasQuantity||!note.trim()||exceedsStock||saving} onClick={async()=>{setSaving(true);try{await onSave(warehouse,quantities,note.trim());}finally{setSaving(false);}}}><Minus/> {saving?"Guardando...":"Restar stock"}</Btn></div></Modal>}

function CatalogProductModal({
  product,
  onSave,
  close,
}: {
  product?: ProductPrice;
  onSave: (product: ProductPrice) => Promise<boolean>;
  close: () => void;
}) {
  const [sku, setSku] = useState(product?.sku || "");
  const [name, setName] = useState(product?.product || "");
  const [brand, setBrand] = useState(product?.brand || "");
  const [presentation, setPresentation] = useState<"CAJA" | "BOLSA" | "LATA">(
    product?.presentation || "BOLSA",
  );
  const [unitMeasure, setUnitMeasure] = useState(String(product?.unitMeasure || 1));
  const [weight, setWeight] = useState(String(product?.weightKg || ""));
  const [unitsPerPlancha, setUnitsPerPlancha] = useState(
    String(product?.unitsPerPlancha || 6),
  );
  const [price, setPrice] = useState(String(product?.unitPrice || ""));
  const [saleModes, setSaleModes] = useState<SaleMode[]>(
    product?.saleModes?.length ? product.saleModes : ["UNIDADES", "PLANCHAS"],
  );
  const [status, setStatus] = useState<Status>(product?.status || "ACTIVO");
  const [saving, setSaving] = useState(false);
  const toggleMode = (mode: SaleMode) =>
    setSaleModes((current) =>
      current.includes(mode)
        ? current.filter((item) => item !== mode)
        : [...current, mode],
    );
  const save = async () => {
    if (
      !sku.trim() ||
      !name.trim() ||
      !brand.trim() ||
      Number(weight) <= 0 ||
      Number(unitMeasure) <= 0 ||
      (saleModes.includes("PLANCHAS") && Number(unitsPerPlancha) <= 0) ||
      !saleModes.length ||
      saving
    )
      return;
    setSaving(true);
    const measure = Math.max(1, Math.floor(Number(unitMeasure) || 1));
    const perPlancha = Math.max(1, Math.floor(Number(unitsPerPlancha) || 1));
    const unitPrice = Math.max(0, Number(price) || 0);
    const saved = await onSave({
      sku: sku.trim().toUpperCase(),
      product: name.trim().toUpperCase(),
      brand: brand.trim().toUpperCase(),
      presentation,
      unitMeasure: measure,
      weightKg: Number(weight),
      unitsPerPlancha: perPlancha,
      unitsPerPackage: measure,
      unitPrice,
      totalPrice: unitPrice * measure,
      saleModes,
      status,
      updatedAt: new Date().toISOString(),
    });
    setSaving(false);
    if (saved) close();
  };
  return (
    <Modal
      title={product ? "Editar producto / marca" : "Nuevo producto / marca"}
      detail="Este catálogo alimenta las ventas por Unidades y Planchas y permite agrupar correctamente el dashboard por Marca."
      close={close}
    >
      <div className="form-grid">
        <Field label="SKU / Código *">
          <Input value={sku} onChange={setSku} readOnly={Boolean(product)} />
        </Field>
        <Field label="Producto *">
          <Input value={name} onChange={setName} />
        </Field>
        <Field label="Marca *">
          <Input value={brand} onChange={setBrand} />
        </Field>
        <SelectField
          label="Presentación *"
          value={presentation}
          onChange={(value) => setPresentation(value as "CAJA" | "BOLSA" | "LATA")}
          items={[
            { value: "CAJA", label: "CAJA" },
            { value: "BOLSA", label: "BOLSA" },
            { value: "LATA", label: "LATA" },
          ]}
        />
        <Field label="Medida unitaria *">
          <Input
            type="number"
            value={unitMeasure}
            onChange={setUnitMeasure}
            min={1}
            step={1}
          />
        </Field>
        <Field label="Gramaje por unidad (kg) *">
          <Input
            type="number"
            value={weight}
            onChange={setWeight}
            min={0.001}
            step={0.001}
          />
        </Field>
        <Field label="Unidades por plancha *">
          <Input
            type="number"
            value={unitsPerPlancha}
            onChange={setUnitsPerPlancha}
            min={1}
            step={1}
            disabled={!saleModes.includes("PLANCHAS")}
          />
        </Field>
        <Field label="Precio unitario referencial (S/)">
          <Input
            type="number"
            value={price}
            onChange={setPrice}
            min={0}
            step={0.01}
          />
        </Field>
        <Field label="Disponible en *">
          <div className="catalog-checks">
            <label>
              <input
                type="checkbox"
                checked={saleModes.includes("UNIDADES")}
                onChange={() => toggleMode("UNIDADES")}
              />{" "}
              Venta unitaria
            </label>
            <label>
              <input
                type="checkbox"
                checked={saleModes.includes("PLANCHAS")}
                onChange={() => toggleMode("PLANCHAS")}
              />{" "}
              Planchas
            </label>
          </div>
        </Field>
        <SelectField
          label="Estado *"
          value={status}
          onChange={(value) => setStatus(value as Status)}
          items={[
            { value: "ACTIVO", label: "ACTIVO" },
            { value: "INACTIVO", label: "INACTIVO" },
          ]}
        />
      </div>
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>
          Cancelar
        </Btn>
        <Btn
          disabled={
            saving ||
            !sku.trim() ||
            !name.trim() ||
            !brand.trim() ||
            Number(weight) <= 0 ||
            Number(unitMeasure) <= 0 ||
            !saleModes.length ||
            (saleModes.includes("PLANCHAS") && Number(unitsPerPlancha) <= 0)
          }
          onClick={() => void save()}
        >
          <CheckCircle2 /> {saving ? "Guardando..." : "Guardar"}
        </Btn>
      </div>
    </Modal>
  );
}

function CatalogCategoryModal({
  category,
  onSave,
  close,
}: {
  category?: Category;
  onSave: (category: Category) => Promise<boolean>;
  close: () => void;
}) {
  const [id, setId] = useState(category?.id || "");
  const [name, setName] = useState(category?.name || "");
  const [status, setStatus] = useState<Status>(category?.status || "ACTIVO");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!id.trim() || !name.trim() || saving) return;
    setSaving(true);
    const saved = await onSave({
      id: id
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, "_"),
      name: name.trim().toUpperCase(),
      status,
      updatedAt: new Date().toISOString(),
    });
    setSaving(false);
    if (saved) close();
  };
  return (
    <Modal
      title={category ? "Editar categoría" : "Nueva categoría"}
      detail="Las categorías activas aparecerán en el registro de clientes."
      close={close}
    >
      <div className="form-grid">
        <Field label="Código *">
          <Input value={id} onChange={setId} readOnly={Boolean(category)} />
        </Field>
        <Field label="Nombre *">
          <Input value={name} onChange={setName} />
        </Field>
        <SelectField
          label="Estado *"
          value={status}
          onChange={(value) => setStatus(value as Status)}
          items={[
            { value: "ACTIVO", label: "ACTIVO" },
            { value: "INACTIVO", label: "INACTIVO" },
          ]}
        />
      </div>
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>
          Cancelar
        </Btn>
        <Btn disabled={saving || !id.trim() || !name.trim()} onClick={save}>
          {saving ? "Guardando..." : "Guardar categoría"}
        </Btn>
      </div>
    </Modal>
  );
}
function NewClientModal({
  markets,
  categories,
  onSave,
  close,
}: {
  markets: { value: string; label: string }[];
  categories: Category[];
  onSave: (client: Client) => Promise<boolean>;
  close: () => void;
}) {
  const activeCategories = categories.filter(
    (item) => item.status === "ACTIVO",
  );
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [category, setCategory] = useState<ClientCategory>(
    activeCategories[0]?.id || "",
  );
  const [marketId, setMarketId] = useState("");
  // Evita el doble clic y muestra que se está guardando mientras responde el servidor.
  const [saving, setSaving] = useState(false);
  const [clientId] = useState(() => crypto.randomUUID());
  const save = async () => {
    if (!name.trim() || !marketId || saving) return;
    setSaving(true);
    const saved = await onSave({
      id: clientId,
      code: "",
      name: name.trim(),
      phone: phone || undefined,
      category,
      marketId,
      status: "ACTIVO",
    }).finally(() => setSaving(false));
    if (saved) close();
  };
  return (
    <Modal
      title="Crear cliente"
      detail="El código y estado se generan automáticamente."
      close={close}
    >
      <div className="form-grid">
        <Field label="Nombre del cliente *">
          <Input
            value={name}
            onChange={setName}
            testId="input-new-client-name"
          />
        </Field>
        <Field label="Celular (opcional)">
          <Input
            value={phone}
            onChange={setPhone}
            testId="input-new-client-phone"
          />
        </Field>
        <SelectField
          label="Categoría *"
          value={category}
          onChange={setCategory}
          items={activeCategories.map((item) => ({
            value: item.id,
            label: item.name,
          }))}
        />
        <SelectField
          label="Mercado *"
          value={marketId}
          onChange={setMarketId}
          items={markets}
        />
      </div>
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>
          Cancelar
        </Btn>
        <Btn disabled={!category || saving} onClick={save} testId="button-create-client">
          {saving ? "Guardando..." : "Guardar cliente"}
        </Btn>
      </div>
    </Modal>
  );
}
function EditClientModal({
  client,
  markets,
  categories,
  onSave,
  close,
}: {
  client: Client;
  markets: { value: string; label: string }[];
  categories: Category[];
  onSave: (client: Client) => Promise<boolean>;
  close: () => void;
}) {
  const [code, setCode] = useState(client.code);
  const [name, setName] = useState(client.name);
  const [phone, setPhone] = useState(client.phone || "");
  const [category, setCategory] = useState<ClientCategory>(
    client.category || "MIXTO",
  );
  const [marketId, setMarketId] = useState(client.marketId);
  const [status, setStatus] = useState<Status>(client.status);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!code.trim() || !name.trim() || !marketId || saving) return;
    setSaving(true);
    const saved = await onSave({
      ...client,
      code: code.trim().toUpperCase(),
      name: name.trim(),
      phone: phone.trim() || undefined,
      category,
      marketId,
      status,
    });
    setSaving(false);
    if (saved) close();
  };
  const categoryOptions = categories
    .filter((item) => item.status === "ACTIVO" || item.id === category)
    .map((item) => ({ value: item.id, label: item.name }));
  return (
    <Modal
      title="Editar cliente"
      detail="Modifica los datos de la fila seleccionada. El cambio se guardará en DigitalOcean."
      close={close}
    >
      <div className="form-grid">
        <Field label="Código *">
          <Input
            value={code}
            onChange={setCode}
            testId="input-edit-client-code"
          />
        </Field>
        <Field label="Nombre del cliente *">
          <Input
            value={name}
            onChange={setName}
            testId="input-edit-client-name"
          />
        </Field>
        <Field label="Celular">
          <Input
            value={phone}
            onChange={setPhone}
            testId="input-edit-client-phone"
          />
        </Field>
        <SelectField
          label="Categoría *"
          value={category}
          onChange={setCategory}
          items={categoryOptions}
        />
        <SelectField
          label="Mercado *"
          value={marketId}
          onChange={setMarketId}
          items={markets}
        />
        <SelectField
          label="Estado *"
          value={status}
          onChange={(value) => setStatus(value as Status)}
          items={[
            { value: "ACTIVO", label: "ACTIVO" },
            { value: "INACTIVO", label: "INACTIVO" },
          ]}
        />
      </div>
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>
          Cancelar
        </Btn>
        <Btn
          disabled={!code.trim() || !name.trim() || !marketId || saving}
          onClick={save}
          testId="button-save-client-edit"
        >
          {saving ? <RefreshCw className="spin" /> : <CheckCircle2 />}
          {saving ? "Guardando..." : "Guardar cambios"}
        </Btn>
      </div>
    </Modal>
  );
}
function SaleEditModal({
  sale,
  clients,
  markets,
  promoter,
  warehouses,
  onSave,
  close,
}: {
  sale: Sale;
  clients: Client[];
  markets: Market[];
  promoter?: AppUser;
  warehouses: Warehouse[];
  onSave: (
    sale: Sale,
    photos: { receipt: File | null; exchange: File | null },
  ) => Promise<boolean>;
  close: () => void;
}) {
  const [clientId, setClientId] = useState(sale.clientId);
  const [finalClientName, setFinalClientName] = useState(
    sale.finalClientName || "",
  );
  const [amountSoles, setAmountSoles] = useState(String(sale.amountSoles));
  const [saleDate, setSaleDate] = useState(() => {
    const date = new Date(sale.date);
    const offset = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 16);
  });
  const [comment, setComment] = useState(sale.comment || "");
  const originalCount = sale.bonus
    ? Math.max(1, Math.floor(Number(sale.redemptionCount) || 1))
    : 0;
  const originalRequirements = sale.redemptionItems
    ? redemptionItems.reduce(
        (result, item) => ({
          ...result,
          [item.id]: Math.max(0, Number(sale.redemptionItems?.[item.id]) || 0),
        }),
        {} as RedemptionStock,
      )
    : multiplyRedemptionRequirements(
        parseBonusItems(sale.bonus),
        originalCount,
      );
  const saleMarket = markets.find((market) => market.id === sale.marketId);
  const editClient = clients.find((client) => client.id === sale.clientId);
  const editZone = noCanjeZoneOf(saleMarket, editClient);
  // Juliaca y Puno: siempre sin canje, también al editar ventas anteriores.
  const zoneEditWithoutCanje =
    editZone === "JULIACA" ||
    editZone === "PUNO" || (editZone !== null && originalCount === 0 && !sale.bonus);
  // Dinámica de canje de la venta: se puede cambiar al editar (incluida "Venta sin canjes").
  const [editProgram, setEditProgram] = useState<CanjeProgram>(() => normalizeCanjeProgram(sale.canjeProgram));
  const programChanged = editProgram !== normalizeCanjeProgram(sale.canjeProgram);
  const editSinCanje = editProgram === NO_CANJE_PROGRAM_ID;
  const punoWithoutCanje = zoneEditWithoutCanje || editSinCanje;
  const editZoneTitle = noCanjeZoneTitle(editZone, editClient?.name);
  // Minis vendidos por unidad: no se les puede agregar canje
  // (si ya tenían uno registrado antes de esta regla, se conserva).
  const editSaleSku = Object.keys(sale.unitPrices || {})[0] || "";
  const weightWithoutCanje =
    sale.mode === "UNIDADES" &&
    originalCount === 0 &&
    !unitProductAllowsCanje(
      editSaleSku,
      products.find((item) => item.sku === editSaleSku)?.name ||
        UNIT_SALE_PRODUCTS.find((item) => item.sku === editSaleSku)?.label ||
        "",
    );
  const editWithoutCanje = punoWithoutCanje || weightWithoutCanje;
  const saleWarehouse =
    warehouses.find((warehouse) => warehouse.id === saleMarket?.warehouseId) ||
    warehouses.find((warehouse) => warehouse.marketIds?.includes(sale.marketId));
  const warehouseStock = redemptionItems.reduce(
    (result, item) => ({
      ...result,
      [item.id]: Math.max(0, Number(saleWarehouse?.stock?.[item.id]) || 0),
    }),
    {} as RedemptionStock,
  );
  const restoredStock = redemptionItems.reduce(
    (result, item) => ({
      ...result,
      [item.id]: warehouseStock[item.id] + (originalRequirements[item.id] || 0),
    }),
    {} as RedemptionStock,
  );
  const availableCanjes = editWithoutCanje
    ? []
    : bonusProductsFor(
        sale.mode,
        sale.units,
        sale.planchas || 0,
        restoredStock,
      );
  const [canjeProductId, setCanjeProductId] = useState<CanjeProductId | "">(
    availableCanjes.find((product) => product.label === sale.bonus)?.id || "",
  );
  const [redemptionCount, setRedemptionCount] = useState(originalCount || 1);
  const initialAccessory: "MANDIL" | "BATEA" | "NINGUNO" =
    sale.planchaAccessory ||
    ((sale.redemptionItems?.MANDIL || 0) > 0
      ? "MANDIL"
      : (sale.redemptionItems?.BATEA || 0) > 0
        ? "BATEA"
        : "NINGUNO");
  const inferredBaseRequirements: Partial<RedemptionStock> =
    sale.mode === "PLANCHAS"
      ? programFallbackCanje(normalizeCanjeProgram(sale.canjeProgram), {
          mode: "PLANCHAS",
          units: Number(sale.units) || 0,
          planchas: sale.planchas || 0,
          miniOnly: false,
          accessory: initialAccessory,
          multiplier: 1,
        })
      : {};
  // Producto de referencia para deducir el multiplicador (el primero que da la dinámica).
  const inferredMultiplierItem =
    Object.keys(inferredBaseRequirements).find((key) => (Number(inferredBaseRequirements[key]) || 0) > 0) || "AVENA";
  const inferredMultiplier =
    sale.mode === "PLANCHAS" && (sale.planchas || 0) >= 80
      ? Math.max(
          1,
          Math.min(
            4,
            Math.round(
              (Number(sale.redemptionItems?.[inferredMultiplierItem]) || 0) /
                Math.max(1, Number(inferredBaseRequirements[inferredMultiplierItem]) || 1),
            ) || 1,
          ),
        )
      : 1;
  const [planchaAccessory, setPlanchaAccessory] = useState<
    "MANDIL" | "BATEA" | "NINGUNO"
  >(initialAccessory);
  const [planchaMultiplier, setPlanchaMultiplier] = useState(
    Math.max(1, Math.min(4, Number(sale.planchaMultiplier) || inferredMultiplier)),
  );
  const [manualCanje, setManualCanje] = useState<RedemptionStock | null>(null);
  const [canjeEdited, setCanjeEdited] = useState(false);
  const [receipt, setReceipt] = useState<File | null>(null);
  const [exchange, setExchange] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const marketClients = clients.filter(
    (client) =>
      client.marketId === sale.marketId &&
      (client.status === "ACTIVO" || client.id === sale.clientId),
  );
  const parsedAmount = Number(amountSoles);
  const parsedDate = new Date(saleDate);
  const saleMiniLines = (sale.planchaLines || []).filter((line) =>
    isMiniHalfPlanchaProduct(line.sku, line.product),
  );
  const saleMiniOnly =
    Boolean(sale.planchaLines?.length) &&
    saleMiniLines.length === sale.planchaLines?.length;
  const saleMiniEligibleUnits = saleMiniLines.reduce(
    (sum, line) => sum + Math.max(0, Number(line.units) || 0),
    0,
  );
  const saleMiniHalfPlancha =
    sale.mode === "PLANCHAS" &&
    saleMiniOnly &&
    saleMiniEligibleUnits === 24;
  const saleMiniPlanchas =
    sale.mode === "PLANCHAS" && saleMiniOnly && (Number(sale.planchas) || 0) >= 1;
  // Ventas por unidad cuyo canje se calcula solo (Excepcional, zonas, dinámicas nuevas);
  // en Tradicional / Solo Avena por unidad se elige el canje de la lista.
  const editExceptional = !["TRADICIONAL", "EXCEPCIONAL_BATEAS", "SOLO_AVENA", "SOLO_AVENA_ANTIGUA"].includes(editProgram);
  const editAccessoryOptions = programConfigOf(editProgram).accessories.options;
  const selectedCanje = availableCanjes.find(
    (product) => product.id === canjeProductId,
  );
  // Programas de zona (solo se ven sus productos en el formulario de corrección).
  const editZoneProgram = programById(editProgram)?.zones.mode === "ONLY" ? editProgram : null;
  // Tradicional por unidades: se elige el canje de la lista (Avena por unidad). El resto: por los bloques de su dinámica.
  const calculatedRequirements =
    punoWithoutCanje
      ? zeroRedemptionStock()
      : sale.mode === "UNIDADES" && !editExceptional
        ? selectedCanje
          ? multiplyRedemptionRequirements(parseBonusItems(selectedCanje.label), redemptionCount)
          : emptyRedemptionStock()
        : programFallbackCanje(editProgram, {
            mode: sale.mode,
            units: Number(sale.units) || 0,
            planchas: Number(sale.planchas) || 0,
            miniOnly: saleMiniOnly,
            accessory: planchaAccessory,
            multiplier: planchaMultiplier,
          });
  const effectiveRequirements: Partial<RedemptionStock> =
    punoWithoutCanje
      ? zeroRedemptionStock()
      : sale.mode === "UNIDADES" && editExceptional
      ? calculatedRequirements
      : sale.mode === "UNIDADES" && !selectedCanje
      ? emptyRedemptionStock()
      : sale.mode === "PLANCHAS" && manualCanje
        ? manualCanje
        : calculatedRequirements;
  const editedBonus =
    sale.mode === "PLANCHAS" || editExceptional
      ? canjeRequirementsLabel(effectiveRequirements) || undefined
      : selectedCanje?.label;
  // Mientras no se toque el canje se muestra lo que la venta registró (no el recálculo).
  const shownRequirements: Partial<RedemptionStock> = canjeEdited ? effectiveRequirements : originalRequirements;
  const canjeQuantitiesChanged = redemptionItems.some(
    (item) =>
      Math.max(0, Math.floor(Number(originalRequirements[item.id]) || 0)) !==
      Math.max(0, Math.floor(Number(effectiveRequirements[item.id]) || 0)),
  );
  const missingStock =
    punoWithoutCanje ||
    !canjeEdited ||
    (sale.mode === "UNIDADES" && !selectedCanje && !editExceptional)
      ? undefined
      : requiredRedemptionEntries(effectiveRequirements).find(
          ([itemId, quantity]) => restoredStock[itemId] < quantity,
        );
  const updateManualCanje = (itemId: RedemptionItemId, rawValue: string) => {
    const quantity = Math.max(0, Math.floor(Number(rawValue) || 0));
    setCanjeEdited(true);
    setManualCanje((current) => {
      const base = current
        ? { ...current }
        : redemptionItems.reduce(
            (result, item) => ({
              ...result,
              [item.id]: Math.max(
                0,
                Math.floor(Number(shownRequirements[item.id]) || 0),
              ),
            }),
            {} as RedemptionStock,
          );
      return { ...base, [itemId]: quantity };
    });
  };
  const exchangeEvidenceRequired = Boolean(
    editedBonus || (sale.mode === "PLANCHAS" && !editWithoutCanje),
  );
  const exchangeEvidenceReady =
    !exchangeEvidenceRequired || Boolean(exchange || sale.exchangePhoto);
  const save = async () => {
    if (
      !clientId ||
      (editedBonus && !finalClientName.trim()) ||
      !Number.isFinite(parsedAmount) ||
      parsedAmount <= 0 ||
      Number.isNaN(parsedDate.getTime()) ||
      missingStock ||
      !exchangeEvidenceReady ||
      saving
    )
      return;
    setSaving(true);
    try {
      const saved = await onSave(
        {
          ...sale,
          canjeProgram: editProgram,
          canjeEdited,
          redemptionRuleId: canjeEdited ? undefined : sale.redemptionRuleId,
          redemptionRuleCode: canjeEdited ? undefined : sale.redemptionRuleCode,
          redemptionRuleName: canjeEdited ? undefined : sale.redemptionRuleName,
          redemptionRuleSnapshot: canjeEdited
            ? undefined
            : sale.redemptionRuleSnapshot,
          clientId,
          finalClientName: editedBonus
            ? finalClientName.trim()
            : undefined,
          amountSoles: parsedAmount,
          date: parsedDate.toISOString(),
          comment: comment.trim() || undefined,
          bonus: punoWithoutCanje
            ? undefined
            : sale.mode === "UNIDADES" && !selectedCanje && !editExceptional
              ? undefined
              : editedBonus,
          redemptionCount: punoWithoutCanje
            ? 0
            : sale.mode === "PLANCHAS" || editExceptional
              ? editedBonus
                ? 1
                : 0
              : selectedCanje
                ? redemptionCount
                : 0,
          redemptionItems: punoWithoutCanje
            ? undefined
            : sale.mode === "UNIDADES" && !selectedCanje && !editExceptional
              ? undefined
              : editedBonus
                ? effectiveRequirements
                : undefined,
          planchaAccessory:
            sale.mode === "PLANCHAS"
              ? punoWithoutCanje
                ? "NINGUNO"
                : planchaAccessory
              : undefined,
          planchaMultiplier:
            sale.mode === "PLANCHAS"
              ? punoWithoutCanje
                ? 1
                : planchaMultiplier
              : undefined,
          receiptPhoto: receipt ? `BOLETA - ${sale.id}.jpg` : sale.receiptPhoto,
          exchangePhoto: exchangeEvidenceRequired
            ? exchange
              ? `${editedBonus || "CLIENTE"} - CLIENTE - ${sale.id}.jpg`
              : sale.exchangePhoto
            : undefined,
        },
        { receipt, exchange },
      );
      if (saved) close();
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title="Editar venta"
      detail={zoneEditWithoutCanje ? `${sale.id} · ${editZoneTitle}: esta venta debe permanecer sin canje.` : `${sale.id} · Puedes corregir el canje y reemplazar sus evidencias.`}
      close={close}
    >
      {zoneEditWithoutCanje && (
        <div className="notice">
          <strong>{editZoneTitle}: venta sin canje</strong>
          <p>No se pueden agregar bonificaciones a esta venta.</p>
        </div>
      )}
      {!zoneEditWithoutCanje && editSinCanje && (
        <div className="notice" data-testid="notice-edit-venta-sin-canjes">
          <strong>Venta sin canjes</strong>
          <p>
            {programChanged
              ? "Al guardar se quita el canje de esta venta y lo entregado vuelve al Almacén."
              : "Esta venta se registró solo con el Panetón; no lleva canje."}
          </p>
        </div>
      )}
      {!zoneEditWithoutCanje && !weightWithoutCanje && (
        <div className="form-grid">
          <SelectField
            label="Dinámica de canje"
            value={editProgram}
            onChange={(value) => {
              const next = normalizeCanjeProgram(value);
              setEditProgram(next);
              setManualCanje(null);
              // Volver a la dinámica original sin tocar cantidades = conservar el canje registrado.
              setCanjeEdited(next !== normalizeCanjeProgram(sale.canjeProgram));
              if (!programConfigOf(next).accessories.options.includes(planchaAccessory as "MANDIL" | "BATEA"))
                setPlanchaAccessory("NINGUNO");
            }}
            items={sortedPrograms(canjePrograms())
              .filter(
                (program) =>
                  program.id === normalizeCanjeProgram(sale.canjeProgram) ||
                  (program.status === "ACTIVO" && programAllowedInLocation(program, saleWarehouse, saleMarket)),
              )
              .map((program) => ({
                value: program.id,
                label:
                  canjePrograms().filter((entry) => entry.groupId === program.groupId).length > 1
                    ? `${program.groupName} · ${program.versionName}`
                    : program.name,
              }))}
          />
        </div>
      )}
      {!punoWithoutCanje && weightWithoutCanje && (
        <div className="notice">
          <strong>{UNIT_NO_CANJE_TITLE}</strong>
          <p>{UNIT_NO_CANJE_DETAIL}</p>
        </div>
      )}

      <div className="form-grid">
        <SelectField
          label="Cliente *"
          value={clientId}
          onChange={setClientId}
          items={marketClients.map((client) => ({
            value: client.id,
            label: `${client.code} · ${client.name}`,
          }))}
        />
        {editedBonus && (
          <Field label="Nombre Cliente Final *">
            <Input
              value={finalClientName}
              onChange={setFinalClientName}
              placeholder="Nombre de quien recibe el canje"
              maxLength={120}
              testId="input-edit-sale-final-client"
            />
          </Field>
        )}
        <Field label="Importe total (S/) *">
          <Input
            type="number"
            value={amountSoles}
            onChange={setAmountSoles}
            min={0.01}
            step={0.01}
            testId="input-edit-sale-amount"
          />
        </Field>
        <Field label="Fecha y hora de venta *">
          <Input
            type="datetime-local"
            value={saleDate}
            onChange={setSaleDate}
            testId="input-edit-sale-date"
          />
        </Field>
        {!editWithoutCanje && sale.mode === "UNIDADES" && editExceptional ? (
          <div className="notice">
            <strong>{programLabel(editProgram)}: {canjeRequirementsLabel(effectiveRequirements) || "sin canje"}</strong>
            <p>Canje calculado con la dinámica de la venta.</p>
          </div>
        ) : !editWithoutCanje && sale.mode === "UNIDADES" ? (
          <SelectField
            label="Canje"
            value={canjeProductId}
            onChange={(value) => {
              setCanjeProductId(value as CanjeProductId | "");
              setCanjeEdited(true);
            }}
            items={[
              { value: "", label: "Sin canje" },
              ...availableCanjes.map((product) => ({
                value: product.id,
                label: product.label,
              })),
            ]}
          />
        ) : !editWithoutCanje && sale.mode === "PLANCHAS" ? (
          <>
            {(sale.planchas || 0) >= 10 && editAccessoryOptions.length > 0 && (
              <SelectField
                label="Dinámica de canje"
                value={planchaAccessory}
                onChange={(value) => {
                  setPlanchaAccessory(
                    value as "MANDIL" | "BATEA" | "NINGUNO",
                  );
                  setCanjeEdited(true);
                  setManualCanje(null);
                }}
                items={[
                  { value: "NINGUNO", label: "Sin Mandil / Batea" },
                  ...editAccessoryOptions.map((option) => ({ value: option, label: option === "MANDIL" ? "Con Mandil" : "Con Batea" })),
                ]}
              />
            )}
            {(sale.planchas || 0) >= 80 && !saleMiniOnly && (
              <Field label="Multiplicador de canje *">
                <select
                  className="select"
                  value={planchaMultiplier}
                  onChange={(event) => {
                    setPlanchaMultiplier(
                      Math.max(1, Math.min(4, Number(event.target.value) || 1)),
                    );
                    setCanjeEdited(true);
                    setManualCanje(null);
                  }}
                  data-testid="select-edit-plancha-multiplier"
                >
                  <option value={1}>x1</option>
                  <option value={2}>x2</option>
                  <option value={3}>x3</option>
                  <option value={4}>x4</option>
                </select>
              </Field>
            )}
            <Field label={canjeEdited ? "Canje nuevo" : "Canje registrado en la venta"} className="full-field">
              <div className="stock-callout" data-testid="edit-canje-callout">
                <Gift />
                <div>
                  <strong>{(canjeEdited ? editedBonus : sale.bonus) || "Sin canje"}</strong>
                  <small>
                    {!canjeEdited
                      ? `Es lo que se entregó y descontó del Almacén. Con la dinámica actual correspondería: ${editedBonus || "sin canje"}. Para cambiarlo, elige otra dinámica o corrige las cantidades.`
                      : manualCanje
                        ? "Corrección manual activa. Estas cantidades reemplazarán el canje anterior al guardar."
                        : `Calculado con ${programLabel(editProgram)}. Reemplazará el canje anterior al guardar (se devuelve lo anterior al Almacén y se descuenta lo nuevo).`}
                  </small>
                </div>
              </div>
              <div className="form-grid" style={{ marginTop: 12 }}>
                {redemptionItemsForWarehouse(saleWarehouse)
                  .filter((item) =>
                    editZoneProgram
                      ? programConfigItemIds(programConfigOf(editZoneProgram)).includes(item.id) ||
                        (Number(shownRequirements[item.id]) || 0) > 0
                      : true,
                  )
                  .map((item) => (
                  <Field key={item.id} label={item.label + " entregado"}>
                    <Input
                      type="number"
                      min={0}
                      step={1}
                      value={String(
                        Math.max(
                          0,
                          Number(shownRequirements[item.id]) || 0,
                        ),
                      )}
                      onChange={(value) => updateManualCanje(item.id, value)}
                      testId={"input-edit-canje-" + item.id.toLowerCase()}
                    />
                  </Field>
                ))}
              </div>
              {manualCanje && (
                <div className="modal-actions" style={{ marginTop: 8 }}>
                  <Btn
                    variant="outline"
                    onClick={() => {
                      setCanjeEdited(true);
                      setManualCanje(null);
                    }}
                    testId="button-reset-edit-canje"
                  >
                    <RefreshCw /> Volver al cálculo automático
                  </Btn>
                </div>
              )}
            </Field>
          </>
        ) : null}
        {!editWithoutCanje && sale.mode === "UNIDADES" && selectedCanje && (
          <Field label="Número de canjes *">
            <select
              className="select"
              value={redemptionCount}
              onChange={(event) => {
                setRedemptionCount(Number(event.target.value));
                setCanjeEdited(true);
              }}
              data-testid="select-edit-redemption-count"
            >
              <option value={1}>1 canje</option>
              <option value={2}>2 canjes</option>
              <option value={3}>3 canjes</option>
            </select>
          </Field>
        )}
        <Field label="Comentario" className="full-field">
          <textarea
            className="input textarea"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            maxLength={300}
            rows={3}
            data-testid="input-edit-sale-comment"
          />
        </Field>
      </div>
      {!editWithoutCanje && (sale.mode !== "UNIDADES" || selectedCanje) ? (
        missingStock && (
        <div className="stock-warning">
          <PackageCheck /> Stock insuficiente de{" "}
          {redemptionLabel(missingStock[0])}. El canje anterior se devuelve
          antes de aplicar el nuevo.
        </div>
        )
      ) : null}
      <div className="evidence-grid">
        <div>
          <PhotoThumbnail label="Boleta actual" src={sale.receiptPhoto} />
          <PhotoField
            label="Reemplazar boleta"
            hint="Déjalo vacío para conservar la actual"
            file={receipt}
            setFile={setReceipt}
          />
        </div>
        <div>
          {sale.exchangePhoto && (
            <PhotoThumbnail label="Canje actual" src={sale.exchangePhoto} />
          )}
          <PhotoField
            label="Reemplazar foto de canje"
            hint={
              exchangeEvidenceRequired
                ? "Obligatoria si el canje no tenía evidencia"
                : "No requerida sin canje"
            }
            file={exchange}
            setFile={setExchange}
            disabled={!exchangeEvidenceRequired}
          />
        </div>
      </div>
      <p className="modal-hint">
        Los productos y cantidades vendidas se conservan. Mientras no toques
        ningún campo de canje, el stock existente no se valida ni recalcula.
        Solo al modificar el canje se ajusta el Almacén al guardar.
      </p>
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>
          Cancelar
        </Btn>
        <Btn
          disabled={
            !clientId ||
            (editedBonus && !finalClientName.trim()) ||
            !Number.isFinite(parsedAmount) ||
            parsedAmount <= 0 ||
            Number.isNaN(parsedDate.getTime()) ||
            Boolean(missingStock) ||
            !exchangeEvidenceReady ||
            saving
          }
          onClick={save}
          testId="button-save-sale-edit"
        >
          {saving ? <RefreshCw className="spin" /> : <CheckCircle2 />}
          {saving ? "Guardando..." : "Guardar cambios"}
        </Btn>
      </div>
    </Modal>
  );
}
function matchesTableSearch(
  query: string,
  fields: (string | number | undefined | null)[],
) {
  const normalize = (text: string) =>
    text
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("es-PE")
      .replace(/\s+/g, " ")
      .trim();
  const text = normalize(fields.filter((value) => value != null).join(" "));
  return normalize(query)
    .split(" ")
    .filter(Boolean)
    .every((term) => text.includes(term));
}
/* ---------- Filtros en cascada: Región → Ciudad → Mercado → Cliente (+ Promotor y fechas) ---------- */
type CascadeFilter = {
  region: string;
  city: string;
  marketId: string;
  clientId: string;
  promoterId: string;
  from: string;
  to: string;
};
const emptyCascade: CascadeFilter = { region: "", city: "", marketId: "", clientId: "", promoterId: "", from: "", to: "" };
type CascadeRecord = { marketId: string; clientId?: string; promoterId?: string; date: string };
const cascadeRegionOf = (market?: Market) => normalizeLocationValue(market?.region || market?.department) || "SIN REGIÓN";
const cascadeCityOf = (market?: Market) => normalizeLocationValue(market?.province) || "SIN CIUDAD";
function cascadeActive(filter: CascadeFilter) {
  return Object.values(filter).some(Boolean);
}
/** ¿El registro cumple los filtros? `skip` ignora un filtro (para calcular sus opciones). */
function matchesCascade(
  filter: CascadeFilter,
  record: CascadeRecord,
  marketMap: Record<string, Market | undefined>,
  skip: Partial<Record<keyof CascadeFilter, boolean>> = {},
) {
  const market = marketMap[record.marketId];
  if (!skip.region && filter.region && cascadeRegionOf(market) !== filter.region) return false;
  if (!skip.city && filter.city && cascadeCityOf(market) !== filter.city) return false;
  if (!skip.marketId && filter.marketId && record.marketId !== filter.marketId) return false;
  if (!skip.clientId && filter.clientId && record.clientId !== filter.clientId) return false;
  if (!skip.promoterId && filter.promoterId && record.promoterId !== filter.promoterId) return false;
  if (filter.from || filter.to) {
    const day = attendanceDay(record.date);
    if (filter.from && day < filter.from) return false;
    if (filter.to && day > filter.to) return false;
  }
  return true;
}
function uniqueSorted(values: string[]) {
  return Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b, "es"));
}
/**
 * Barra de filtros encadenados. Cada filtro solo ofrece opciones compatibles con
 * los anteriores; al cambiar uno, los inferiores que ya no aplican se limpian solos.
 */
function CascadeFilterBar({
  value,
  onChange,
  markets,
  clients,
  users,
  records,
  shown,
  total,
  noun,
  testId,
}: {
  value: CascadeFilter;
  onChange: (value: CascadeFilter) => void;
  markets: Market[];
  clients: Client[];
  users: AppUser[];
  records: CascadeRecord[];
  shown: number;
  total: number;
  noun: string;
  testId: string;
}) {
  const marketMap = Object.fromEntries(markets.map((market) => [market.id, market])) as Record<string, Market | undefined>;
  const options = (filter: CascadeFilter) => {
    const inRegion = markets.filter((market) => !filter.region || cascadeRegionOf(market) === filter.region);
    const inCity = inRegion.filter((market) => !filter.city || cascadeCityOf(market) === filter.city);
    const marketIds = new Set((filter.marketId ? inCity.filter((m) => m.id === filter.marketId) : inCity).map((m) => m.id));
    return {
      regions: uniqueSorted(markets.map(cascadeRegionOf)),
      cities: uniqueSorted(inRegion.map(cascadeCityOf)),
      markets: inCity,
      clients: clients.filter((client) => marketIds.has(client.marketId)),
      promoterIds: uniqueSorted(
        records
          .filter((record) => matchesCascade(filter, record, marketMap, { promoterId: true }))
          .map((record) => record.promoterId || ""),
      ),
    };
  };
  const sanitize = (next: CascadeFilter) => {
    const result = { ...next };
    let o = options(result);
    if (result.region && !o.regions.includes(result.region)) result.region = "";
    o = options(result);
    if (result.city && !o.cities.includes(result.city)) result.city = "";
    o = options(result);
    if (result.marketId && !o.markets.some((market) => market.id === result.marketId)) result.marketId = "";
    o = options(result);
    if (result.clientId && !o.clients.some((client) => client.id === result.clientId)) result.clientId = "";
    o = options(result);
    if (result.promoterId && !o.promoterIds.includes(result.promoterId)) result.promoterId = "";
    if (result.from && result.to && result.from > result.to) result.to = result.from;
    return result;
  };
  const set = (key: keyof CascadeFilter) => (next: string) => onChange(sanitize({ ...value, [key]: next }));
  const current = options(value);
  const userName = (id: string) => users.find((person) => person.id === id)?.name || id;
  // Se muestra plegado: solo el botón "Filtros", los filtros activos y el conteo.
  // Se oculta solo al tocar fuera, con Escape o al bajar por la tabla.
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const startY = window.scrollY;
    const onPointer = (event: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    const onScroll = () => { if (Math.abs(window.scrollY - startY) > 160) setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll);
    };
  }, [open]);
  const shortDate = (date: string) => date ? date.split("-").reverse().join("/") : "";
  const chips: { key: keyof CascadeFilter; label: string }[] = [
    { key: "region" as const, label: value.region },
    { key: "city" as const, label: value.city },
    { key: "marketId" as const, label: value.marketId ? marketMap[value.marketId]?.name || value.marketId : "" },
    { key: "clientId" as const, label: value.clientId ? clients.find((client) => client.id === value.clientId)?.name || value.clientId : "" },
    { key: "promoterId" as const, label: value.promoterId ? userName(value.promoterId) : "" },
    { key: "from" as const, label: value.from ? `Desde ${shortDate(value.from)}` : "" },
    { key: "to" as const, label: value.to ? `Hasta ${shortDate(value.to)}` : "" },
  ].filter((chip) => chip.label);
  return (
    <div ref={boxRef} className={`cascade-bar${open ? " is-open" : ""}`} data-testid={testId} role="group" aria-label={`Filtros de ${noun}`}>
      <div className="cascade-summary">
        <button type="button" className="cascade-toggle" aria-expanded={open} onClick={() => setOpen((current) => !current)} data-testid={`${testId}-toggle`}>
          <SlidersHorizontal /> Filtros
          {chips.length > 0 && <span className="cascade-count">{chips.length}</span>}
          <ChevronDown className="cascade-chevron" />
        </button>
        <div className="cascade-chips">
          {chips.map((chip) => (
            <span className="cascade-chip" key={chip.key}>
              {chip.label}
              <button type="button" aria-label={`Quitar ${chip.label}`} onClick={() => set(chip.key)("")}><X /></button>
            </span>
          ))}
        </div>
        <strong role="status" aria-live="polite">{shown.toLocaleString("es-PE")} de {total.toLocaleString("es-PE")} {noun}</strong>
        {cascadeActive(value) && (
          <Btn variant="ghost" onClick={() => onChange(emptyCascade)} testId={`${testId}-clear`}>
            <X /> Limpiar
          </Btn>
        )}
      </div>
      {open && (
        <div className="cascade-fields">
          <SelectField label="Región" value={value.region} onChange={set("region")} placeholder="Todas"
            items={current.regions.map((region) => ({ value: region, label: region }))} />
          <SelectField label="Ciudad" value={value.city} onChange={set("city")} placeholder="Todas"
            items={current.cities.map((city) => ({ value: city, label: city }))} />
          <SelectField label="Mercado" value={value.marketId} onChange={set("marketId")} placeholder="Todos"
            items={current.markets.map((market) => ({ value: market.id, label: market.name }))} />
          <SelectField label="Cliente" value={value.clientId} onChange={set("clientId")} placeholder="Todos"
            items={current.clients.map((client) => ({ value: client.id, label: client.name || client.code }))} />
          <SelectField label="Promotor" value={value.promoterId} onChange={set("promoterId")} placeholder="Todos"
            items={current.promoterIds.map((id) => ({ value: id, label: userName(id) }))} />
          <Field label="Desde">
            <input className="input" type="date" value={value.from} max={value.to || undefined}
              onChange={(event) => set("from")(event.target.value)} data-testid={`${testId}-from`} />
          </Field>
          <Field label="Hasta">
            <input className="input" type="date" value={value.to} min={value.from || undefined}
              onChange={(event) => set("to")(event.target.value)} data-testid={`${testId}-to`} />
          </Field>
        </div>
      )}
    </div>
  );
}

function TableSearch({
  value,
  onChange,
  fields,
  count,
  total,
}: {
  value: string;
  onChange: (value: string) => void;
  fields: string;
  count: number;
  total: number;
}) {
  return (
    <div className="table-search">
      <label className="table-search-label">
        Buscar en todos los campos
        <Input
          value={value}
          onChange={onChange}
          placeholder="Escribe una o varias palabras…"
        />
      </label>
      <div className="table-search-detail">
        <small>{fields}</small>
        {value && (
          <Btn variant="ghost" onClick={() => onChange("")}>
            Limpiar
          </Btn>
        )}
      </div>
      <small role="status" aria-live="polite">
        {count} de {total} registros
        {count === 0 ? " · No hay coincidencias" : ""}
      </small>
    </div>
  );
}

// ---------------------------------------------------------------- Módulo Dinámicas
// Admin y Analista: ver, editar y crear dinámicas de canje y productos de canje sin tocar código.
// Cada dinámica se define por bloques (1, 4, 10 y 80 planchas), unidades y minis; al guardar, el servidor
// regenera sus tramos en la Tabla Canjes (1, 2–3, 4, 5–7, 8–9, 10, 11–13, 14–19, 20–79, 80, 81+).
type DynamicsDraft = {
  isNew: boolean;
  program: CanjeProgramDef;
  config: ProgramConfig;
  columns: string[];
  zonesText: string;
  marketSearch: string;
};
function blankProgramDef(): CanjeProgramDef {
  return {
    id: "",
    name: "",
    groupId: "",
    groupName: "",
    versionName: "",
    detail: "",
    order: (Math.max(0, ...canjePrograms().filter((program) => !program.noCanje).map((program) => program.order)) || 50) + 10,
    status: "ACTIVO",
    zones: { mode: "ALL", list: [] },
    validFrom: null,
    validTo: null,
    fallbackId: null,
    minPlanchasByZone: [],
    onlyLargePanetones: false,
    multiplier: true,
  };
}
function zonesSummary(program: CanjeProgramDef, marketNames?: Map<string, string>) {
  if (program.zones.mode === "ALL") return "Todos los almacenes";
  if (program.zones.mode === "MARKETS") {
    const ids = program.zones.markets || [];
    if (!ids.length) return "Sin mercados (no aparece en ninguna venta)";
    const names = ids.map((id) => marketNames?.get(id) || id);
    return `Solo ${ids.length} mercado${ids.length === 1 ? "" : "s"}: ${names.join(", ")}`;
  }
  const list = program.zones.list.map(titleCaseZone).join(", ");
  return program.zones.mode === "ONLY" ? `Solo ${list}` : `Todos menos ${list}`;
}
function titleCaseZone(zone: string) {
  return zone.toLowerCase().replace(/(^|\s)\S/g, (letter) => letter.toUpperCase());
}
function formatProgramDay(day?: string | null) {
  if (!day) return "";
  const [year, month, date] = day.split("-");
  return `${date}/${month}/${year}`;
}
function vigenciaSummary(program: CanjeProgramDef) {
  if (program.validFrom && program.validTo) return `Del ${formatProgramDay(program.validFrom)} al ${formatProgramDay(program.validTo)}`;
  if (program.validFrom) return `Desde ${formatProgramDay(program.validFrom)}`;
  if (program.validTo) return `Hasta ${formatProgramDay(program.validTo)}`;
  return "Siempre";
}
function canjeItemNames(): Record<string, string> {
  return Object.fromEntries(canjeCatalog.items.map((item) => [item.id, item.name]));
}
function toRuleRows(rules: RedemptionRule[]): CanjeRuleRow[] {
  return rules.map((rule) => ({
    id: rule.id,
    code: rule.code,
    name: rule.name,
    saleMode: rule.saleMode,
    quantityBasis: rule.quantityBasis,
    minQuantity: Number(rule.minQuantity) || 0,
    maxQuantity: rule.maxQuantity === null || rule.maxQuantity === undefined ? null : Number(rule.maxQuantity),
    minExclusive: Boolean(rule.minExclusive),
    repeatable: Boolean(rule.repeatable),
    stepQuantity: rule.stepQuantity ?? null,
    eligibleSkus: rule.eligibleSkus || [],
    accessory: rule.accessory,
    items: (rule.items || {}) as Record<string, number>,
    validFrom: rule.validFrom || null,
    validTo: rule.validTo || null,
    priority: Number(rule.priority) || 0,
    status: rule.status === "INACTIVO" ? "INACTIVO" : "ACTIVO",
    program: ruleProgramId(rule),
  }));
}
function CanjeItemsInputs({
  columns,
  items,
  onChange,
  testId,
}: {
  columns: string[];
  items: Record<string, number>;
  onChange: (items: Record<string, number>) => void;
  testId: string;
}) {
  const names = canjeItemNames();
  return (
    <>
      {columns.map((itemId) => (
        <input
          key={itemId}
          className="input dyn-qty"
          type="number"
          min={0}
          step={1}
          aria-label={names[itemId] || itemId}
          value={Number(items[itemId]) || ""}
          placeholder="0"
          onChange={(event) => {
            const qty = Math.max(0, Math.floor(Number(event.target.value) || 0));
            const next = { ...items };
            if (qty) next[itemId] = qty;
            else delete next[itemId];
            onChange(next);
          }}
          data-testid={`${testId}-${itemId.toLowerCase()}`}
        />
      ))}
    </>
  );
}
function CanjeDynamicsModule({
  user,
  notify,
  markets = [],
  warehouseNames = {},
}: {
  user: AppUser;
  notify: (message: string, error?: boolean) => void;
  markets?: Market[];
  /** Nombre del almacén por id: para buscar y marcar los mercados por almacén. */
  warehouseNames?: Record<string, string>;
}) {
  const marketNames = new Map(markets.map((market) => [market.id, market.name]));
  useCanjeCatalog();
  const [rules, setRules] = useState<RedemptionRule[]>([]);
  const [draft, setDraft] = useState<DynamicsDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [itemsOpen, setItemsOpen] = useState(false);
  const [newItemName, setNewItemName] = useState("");
  const [search, setSearch] = useState("");
  const authHeaders = {
    "Content-Type": "application/json",
    "x-admin-dni": user.dni,
    "x-admin-key": sessionAdminKey(user),
  };
  const loadRules = async () => {
    try {
      const response = await fetch("/api/app-storage/redemption-rules");
      const payload = await response.json();
      if (response.ok) setRules(Array.isArray(payload.rules) ? payload.rules : []);
    } catch {
      /* la vista previa de cambios queda vacía */
    }
  };
  useEffect(() => {
    void reloadCanjeCatalog().catch((error) => notify(error instanceof Error ? error.message : "No se pudieron cargar las dinámicas.", true));
    void loadRules();
  }, []);
  const programs = sortedPrograms(canjePrograms());
  const names = canjeItemNames();
  const visible = programs.filter((program) =>
    `${program.name} ${program.groupName} ${program.versionName} ${program.id} ${zonesSummary(program, marketNames)}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const groups = [...new Map(programs.map((program) => [program.groupId, program.groupName])).entries()];

  const openEditor = (program: CanjeProgramDef | null) => {
    const base = program ? { ...program, zones: { ...program.zones, list: [...program.zones.list], markets: [...(program.zones.markets || [])] }, minPlanchasByZone: [...(program.minPlanchasByZone || [])] } : blankProgramDef();
    const config = program ? normalizeProgramConfig(programConfigOf(program.id)) : normalizeProgramConfig({});
    const used = programConfigItemIds(config).filter((id) => id !== "MANDIL" || !config.accessories.options.includes("MANDIL")).filter((id) => id !== "BATEA" || Object.values(config.blocks).some((items) => items.BATEA) || config.units.some((tier) => tier.items.BATEA) || !config.accessories.options.includes("BATEA"));
    setDraft({
      isNew: !program,
      program: base,
      config,
      columns: used.length ? used : canjeCatalog.items.filter((item) => item.status === "ACTIVO").slice(0, 1).map((item) => item.id),
      zonesText: base.zones.list.join(", "),
      marketSearch: "",
    });
  };
  const updateProgram = (patch: Partial<CanjeProgramDef>) => setDraft((current) => (current ? { ...current, program: { ...current.program, ...patch } } : current));
  const updateConfig = (patch: Partial<ProgramConfig>) => setDraft((current) => (current ? { ...current, config: { ...current.config, ...patch } } : current));

  const draftProgram = draft
    ? (normalizeProgramDef({
        ...draft.program,
        id: draft.isNew ? canjeCode(draft.program.name) || "NUEVA_DINAMICA" : draft.program.id,
        groupId: draft.program.groupId || canjeCode(draft.program.groupName || draft.program.name),
        zones: {
          mode: draft.program.zones.mode,
          list: draft.zonesText.split(/[,;\n]/).map((zone) => zone.trim()).filter(Boolean),
          markets: draft.program.zones.markets || [],
        },
      }) as CanjeProgramDef | null)
    : null;
  const draftConfig = draft ? normalizeProgramConfig(draft.config) : null;
  const currentRules = draftProgram ? toRuleRows(rules).filter((rule) => rule.program === draftProgram.id) : [];
  const preview = draftProgram && draftConfig ? generateProgramRules(draftProgram, draftConfig, currentRules) : [];
  const differences = draft && !draft.isNew && draftProgram ? compareProgramRules(preview, currentRules) : [];
  const configErrors = draftConfig ? programConfigErrors(draftConfig) : [];

  const save = async () => {
    if (!draft || !draftProgram || !draftConfig) return;
    if (!draft.program.name.trim()) return notify("Escribe el nombre de la dinámica.", true);
    if (configErrors.length) return notify(configErrors.join(" "), true);
    setSaving(true);
    try {
      const response = await fetch("/api/app-storage/canje-programs", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ isNew: draft.isNew, program: draftProgram, config: draftConfig }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message || "No se pudo guardar la dinámica.");
      applyCanjeCatalog(payload, true);
      await loadRules();
      setDraft(null);
      notify(
        `Dinámica ${draftProgram.name} guardada: ${payload.rulesSaved || 0} tramos en la Tabla Canjes${payload.rulesDisabled ? `, ${payload.rulesDisabled} desactivados` : ""}.`,
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : "No se pudo guardar la dinámica.", true);
    } finally {
      setSaving(false);
    }
  };
  const saveItem = async (item: { id?: string; name: string; status?: string; isNew?: boolean }) => {
    try {
      const response = await fetch("/api/app-storage/canje-items", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ item }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message || "No se pudo guardar el producto de canje.");
      applyCanjeCatalog(payload, true);
      notify(item.isNew ? `Producto de canje ${item.name} creado. Ya aparece en el stock de los almacenes que usen sus dinámicas.` : "Producto de canje actualizado.");
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : "No se pudo guardar el producto de canje.", true);
      return false;
    }
  };
  const blockSummary = (program: CanjeProgramDef) => {
    if (program.noCanje) return "Solo la venta del Panetón";
    const config = programConfigOf(program.id);
    return (["1", "4", "10", "80"] as const)
      .map((block) => `${block}: ${describeItems(config.blocks[block], names) || "—"}`)
      .join(" · ");
  };

  return (
    <section className="admin-module" data-testid="canje-dynamics-module">
      <div className="admin-intro">
        <div>
          <span className="eyebrow">CANJES</span>
          <h2>Dinámicas</h2>
          <p>
            Todas las dinámicas de canje. Edita sus bloques (1, 4, 10 y 80 planchas), unidades, minis, zonas y vigencia, o crea
            una nueva: al guardar se actualizan sus tramos en la Tabla Canjes y el selector de los promotores.
          </p>
        </div>
        <div className="page-actions">
          <Btn variant="outline" onClick={() => setItemsOpen(true)} testId="button-canje-items">
            <Gift /> Productos de canje
          </Btn>
          <Btn onClick={() => openEditor(null)} testId="button-new-dynamic">
            <Plus /> Nueva dinámica
          </Btn>
        </div>
      </div>
      <section className="panel">
        <div className="panel-body sales-panel-body">
          <TableSearch
            value={search}
            onChange={setSearch}
            fields="Nombre, grupo, versión, código y zonas."
            count={visible.length}
            total={programs.length}
          />
          <div className="module-table-wrap">
            <div className="module-table">
              <div className="module-table-row module-table-header cols-6">
                <span>Dinámica</span>
                <span>Dónde aplica</span>
                <span>Vigencia</span>
                <span>Bloques (planchas)</span>
                <span>Estado</span>
                <span>Acciones</span>
              </div>
              {visible.map((program) => (
                <article className="module-table-row cols-6" key={program.id} data-testid={`dynamic-row-${program.id.toLowerCase()}`}>
                  <span>
                    <strong className="dyn-name" style={dynColorStyle(groupColor(program.groupId))}>
                      <i className="dyn-dot" aria-hidden="true" />
                      {program.name}
                    </strong>
                    <small>
                      {program.groupName}
                      {program.versionName && program.versionName !== program.groupName ? ` · ${program.versionName}` : ""} · {program.id}
                    </small>
                  </span>
                  <span>
                    <strong>{zonesSummary(program, marketNames)}</strong>
                    {program.minPlanchasByZone?.length ? (
                      <small>
                        {program.minPlanchasByZone.map((entry) => `${titleCaseZone(entry.zone)}: desde ${entry.min} planchas`).join(" · ")}
                      </small>
                    ) : null}
                  </span>
                  <span>
                    <strong>{vigenciaSummary(program)}</strong>
                    {program.fallbackId ? <small>Si no aplica: {programLabel(program.fallbackId)}</small> : null}
                  </span>
                  <span>
                    <small>{blockSummary(program)}</small>
                  </span>
                  <span>
                    <StatusPill status={program.status} />
                  </span>
                  <span className="row-actions">
                    <Btn variant="ghost" onClick={() => openEditor(program)} testId={`button-edit-dynamic-${program.id.toLowerCase()}`}>
                      <Pencil /> Editar
                    </Btn>
                  </span>
                </article>
              ))}
            </div>
          </div>
        </div>
      </section>

      {draft && draftProgram && draftConfig && (
        <Modal
          title={draft.isNew ? "Nueva dinámica" : `Editar ${draft.program.name}`}
          detail={
            draft.isNew
              ? `Código: ${canjeCode(draft.program.name) || "(se arma con el nombre)"}`
              : `Código: ${draftProgram.id}. Al guardar se regeneran sus tramos en la Tabla Canjes.`
          }
          close={() => setDraft(null)}
          className="modal-wide dyn-modal"
        >
          <div className="dyn-editor" data-testid="dynamic-editor">
            <h3>Datos</h3>
            <div className="form-grid">
              <Field label="Nombre *">
                <Input value={draft.program.name} onChange={(value) => updateProgram({ name: value })} placeholder="Ej. Canje Tazas (Arequipa)" testId="input-dynamic-name" />
              </Field>
              <Field label="Botón del selector (grupo)">
                <input
                  className="input"
                  list="dynamic-groups"
                  value={draft.program.groupName}
                  placeholder={draft.program.name || "Ej. Tradicional"}
                  onChange={(event) => {
                    const groupName = event.target.value;
                    const existing = groups.find(([, name]) => name.toLowerCase() === groupName.trim().toLowerCase());
                    updateProgram({ groupName, groupId: existing ? existing[0] : canjeCode(groupName) });
                  }}
                  data-testid="input-dynamic-group"
                />
                <datalist id="dynamic-groups">
                  {groups.map(([id, name]) => (
                    <option value={name} key={id} />
                  ))}
                </datalist>
              </Field>
              <Field label="Color (botón y etiqueta en ventas)">
                <span className="dyn-color-field">
                  <input
                    type="color"
                    value={normalizeColor(draft.program.color) || programColor(draft.program)}
                    onChange={(event) => updateProgram({ color: event.target.value.toUpperCase() })}
                    data-testid="input-dynamic-color"
                  />
                  <span className="canje-program-option has-color is-active dyn-color-preview" style={dynColorStyle(normalizeColor(draft.program.color) || programColor(draft.program))}>
                    <strong>{draft.program.groupName || draft.program.name || "Dinámica"}</strong>
                  </span>
                </span>
              </Field>
              <Field label="Versión (si el grupo tiene varias)">
                <Input value={draft.program.versionName} onChange={(value) => updateProgram({ versionName: value })} placeholder="Ej. Nueva (desde 25/11)" />
              </Field>
              <Field label="Detalle (texto corto)">
                <Input value={draft.program.detail} onChange={(value) => updateProgram({ detail: value })} placeholder="Ej. Tazas Todinno desde 4 planchas" testId="input-dynamic-detail" />
              </Field>
              <Field label="Orden en el selector">
                <Input type="number" value={draft.program.order} onChange={(value) => updateProgram({ order: Number(value) || 0 })} />
              </Field>
              <SelectField
                label="Estado"
                value={draft.program.status}
                onChange={(value) => updateProgram({ status: value === "INACTIVO" ? "INACTIVO" : "ACTIVO" })}
                items={[
                  { value: "ACTIVO", label: "Activa" },
                  { value: "INACTIVO", label: "Inactiva (no aparece al vender)" },
                ]}
              />
            </div>

            <h3>Dónde y cuándo aplica</h3>
            <div className="form-grid">
              <SelectField
                label="Zonas"
                value={draft.program.zones.mode}
                onChange={(value) =>
                  updateProgram({
                    zones: {
                      mode: value === "ONLY" || value === "EXCEPT" || value === "MARKETS" ? value : "ALL",
                      list: draft.program.zones.list,
                      markets: draft.program.zones.markets || [],
                    },
                  })
                }
                items={[
                  { value: "ALL", label: "Todos los almacenes" },
                  { value: "ONLY", label: "Solo en estas zonas" },
                  { value: "EXCEPT", label: "Todos menos estas zonas" },
                  { value: "MARKETS", label: "Solo en estos mercados" },
                ]}
              />
              {(draft.program.zones.mode === "ONLY" || draft.program.zones.mode === "EXCEPT") && (
                <Field label="Zonas (separadas por coma)">
                  <Input value={draft.zonesText} onChange={(value) => setDraft({ ...draft, zonesText: value })} placeholder="Ej. CUSCO, AREQUIPA" testId="input-dynamic-zones" />
                </Field>
              )}
              <Field label="Vigente desde">
                <Input type="date" value={draft.program.validFrom || ""} onChange={(value) => updateProgram({ validFrom: value || null })} />
              </Field>
              <Field label="Vigente hasta">
                <Input type="date" value={draft.program.validTo || ""} onChange={(value) => updateProgram({ validTo: value || null })} />
              </Field>
              <SelectField
                label="Si no aplica, usar"
                value={draft.program.fallbackId || ""}
                placeholder="La dinámica por defecto"
                onChange={(value) => updateProgram({ fallbackId: value || null })}
                items={programs
                  .filter((program) => program.id !== draftProgram.id && !program.noCanje)
                  .map((program) => ({ value: program.id, label: program.name }))}
              />
            </div>
            {draft.program.zones.mode === "MARKETS" && (() => {
              const selected = new Set(draft.program.zones.markets || []);
              const toggle = (marketId: string, on: boolean) => {
                const next = new Set(selected);
                if (on) next.add(marketId);
                else next.delete(marketId);
                updateProgram({ zones: { ...draft.program.zones, markets: [...next] } });
              };
              const query = normalizeLocationValue(draft.marketSearch);
              const list = [...markets]
                .filter((market) => market.status !== "INACTIVO" || selected.has(market.id))
                .filter(
                  (market) =>
                    !query ||
                    normalizeLocationValue(
                      `${market.name} ${market.district} ${market.province} ${market.department} ${market.warehouseId ? warehouseNames[market.warehouseId] || "" : ""}`,
                    ).includes(query),
                )
                .sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)) || a.name.localeCompare(b.name));
              return (
                <div className="dyn-markets" data-testid="dynamic-markets">
                  <span className="form-label">
                    Mercados habilitados ({selected.size}) · sus almacenes podrán cargar los productos de esta dinámica
                  </span>
                  {selected.size > 0 && (
                    <div className="dyn-market-chips">
                      {[...selected].map((marketId) => (
                        <button type="button" key={marketId} className="dyn-market-chip" onClick={() => toggle(marketId, false)} title="Quitar">
                          {marketNames.get(marketId) || marketId} ×
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="dyn-market-search">
                    <Input
                      value={draft.marketSearch}
                      onChange={(value) => setDraft({ ...draft, marketSearch: value })}
                      placeholder="Buscar mercado o almacén…"
                      testId="input-dynamic-market-search"
                    />
                    {query && list.some((market) => !selected.has(market.id)) && (
                      <Btn
                        variant="outline"
                        onClick={() =>
                          updateProgram({ zones: { ...draft.program.zones, markets: [...new Set([...selected, ...list.map((market) => market.id)])] } })
                        }
                        testId="button-dynamic-markets-all"
                      >
                        Marcar los {list.length}
                      </Btn>
                    )}
                  </div>
                  <div className="dyn-market-list">
                    {list.slice(0, 60).map((market) => (
                      <label key={market.id} data-testid={`dynamic-market-${market.id}`}>
                        <input type="checkbox" checked={selected.has(market.id)} onChange={(event) => toggle(market.id, event.target.checked)} />
                        <span>
                          {market.name}
                          <small>
                            {" · "}
                            {market.warehouseId && warehouseNames[market.warehouseId]
                              ? `Almacén ${warehouseNames[market.warehouseId]}`
                              : "Sin almacén"}
                            {" · "}
                            {[market.district, market.province].filter(Boolean).join(", ")}
                          </small>
                        </span>
                      </label>
                    ))}
                    {list.length > 60 && <p className="form-hint">Escribe para buscar entre {list.length} mercados.</p>}
                  </div>
                </div>
              );
            })()}
            <p className="form-hint">
              La zona es una palabra que aparece en el departamento, provincia, distrito o nombre del almacén o mercado (ej. CUSCO, HUARAZ, TACNA).
              Juliaca y Puno siguen siempre sin canje.
            </p>
            <div className="dyn-min-zones">
              <span className="form-label">Mínimo de planchas por zona (ej. Tacna: desde 4 planchas; unidades no)</span>
              {(draft.program.minPlanchasByZone || []).map((entry, index) => (
                <div className="dyn-inline" key={index}>
                  <Input
                    value={entry.zone}
                    placeholder="Zona"
                    onChange={(value) =>
                      updateProgram({ minPlanchasByZone: (draft.program.minPlanchasByZone || []).map((row, at) => (at === index ? { ...row, zone: value } : row)) })
                    }
                  />
                  <Input
                    type="number"
                    min={1}
                    value={entry.min}
                    onChange={(value) =>
                      updateProgram({
                        minPlanchasByZone: (draft.program.minPlanchasByZone || []).map((row, at) => (at === index ? { ...row, min: Math.max(1, Number(value) || 1) } : row)),
                      })
                    }
                  />
                  <Btn variant="ghost" onClick={() => updateProgram({ minPlanchasByZone: (draft.program.minPlanchasByZone || []).filter((_, at) => at !== index) })} title="Quitar">
                    <X />
                  </Btn>
                </div>
              ))}
              <Btn variant="outline" onClick={() => updateProgram({ minPlanchasByZone: [...(draft.program.minPlanchasByZone || []), { zone: "", min: 4 }] })}>
                <Plus /> Agregar mínimo por zona
              </Btn>
            </div>
            <div className="dyn-checks">
              <label>
                <input type="checkbox" checked={draft.program.multiplier} onChange={(event) => updateProgram({ multiplier: event.target.checked })} />
                Permite multiplicador x2–x4 desde 80 planchas
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={Boolean(draft.program.onlyLargePanetones)}
                  onChange={(event) => updateProgram({ onlyLargePanetones: event.target.checked })}
                />
                Solo panetones grandes (mayor a 800 g): con unidades o minis no hay canje
              </label>
            </div>

            {draft.program.noCanje ? (
              <div className="notice">
                <strong>Venta sin canjes</strong>
                <p>Esta dinámica solo registra la venta del Panetón: no tiene tabla de canje.</p>
              </div>
            ) : (
              <>
                <h3>Tabla por bloques</h3>
                <p className="form-hint">
                  Los demás tramos se arman sumando bloques: 2–3 = 1 + 1 · 5–7 = 4 + 1 · 8–9 = 4 + 4 · 11–13 = 10 + 1 · 14–19 = 10 + 4 ·
                  20–79 = 10 + 10 · 81 o más = 80 + 10.
                </p>
                <div className="dyn-columns">
                  {draft.columns.map((itemId) => (
                    <span className="dyn-chip" key={itemId}>
                      {names[itemId] || itemId}
                      <button
                        type="button"
                        aria-label={`Quitar ${names[itemId] || itemId}`}
                        onClick={() => {
                          const strip = (items: Record<string, number>) => {
                            const next = { ...items };
                            delete next[itemId];
                            return next;
                          };
                          setDraft({
                            ...draft,
                            columns: draft.columns.filter((id) => id !== itemId),
                            config: {
                              ...draft.config,
                              blocks: { "1": strip(draft.config.blocks["1"]), "4": strip(draft.config.blocks["4"]), "10": strip(draft.config.blocks["10"]), "80": strip(draft.config.blocks["80"]) },
                              units: draft.config.units.map((tier) => ({ ...tier, items: strip(tier.items) })),
                              minis: { half: strip(draft.config.minis.half), full: strip(draft.config.minis.full) },
                            },
                          });
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <select
                    className="select dyn-add-item"
                    value=""
                    onChange={(event) => {
                      if (!event.target.value) return;
                      setDraft({ ...draft, columns: [...draft.columns, event.target.value] });
                    }}
                    data-testid="select-dynamic-add-item"
                  >
                    <option value="">+ Agregar producto de canje</option>
                    {canjeCatalog.items
                      .filter((item) => item.status === "ACTIVO" && !draft.columns.includes(item.id))
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="dyn-grid" style={{ gridTemplateColumns: `minmax(130px, 1.4fr) repeat(${Math.max(1, draft.columns.length)}, minmax(70px, 1fr))` }}>
                  <span className="dyn-head">Compra</span>
                  {draft.columns.map((itemId) => (
                    <span className="dyn-head" key={itemId}>
                      {names[itemId] || itemId}
                    </span>
                  ))}
                  {(["1", "4", "10", "80"] as const).map((block) => (
                    <div className="dyn-row" key={block} style={{ display: "contents" }}>
                      <span className="dyn-label">{block === "1" ? "1 plancha" : `${block} planchas`}</span>
                      <CanjeItemsInputs
                        columns={draft.columns}
                        items={draft.config.blocks[block]}
                        onChange={(items) => updateConfig({ blocks: { ...draft.config.blocks, [block]: items } })}
                        testId={`input-block-${block}`}
                      />
                    </div>
                  ))}
                </div>

                <h3>Mandil / Batea opcional (desde 10 planchas)</h3>
                <div className="dyn-checks">
                  {(["MANDIL", "BATEA"] as const).map((accessory) => (
                    <label key={accessory}>
                      <input
                        type="checkbox"
                        checked={draft.config.accessories.options.includes(accessory)}
                        onChange={(event) =>
                          updateConfig({
                            accessories: {
                              ...draft.config.accessories,
                              options: event.target.checked
                                ? [...draft.config.accessories.options, accessory]
                                : draft.config.accessories.options.filter((option) => option !== accessory),
                            },
                          })
                        }
                      />
                      {accessory === "MANDIL" ? "Con Mandil" : "Con Batea"}
                    </label>
                  ))}
                </div>
                {draft.config.accessories.options.length > 0 && (
                  <div className="form-grid">
                    {(["10", "80"] as const).map((block) => (
                      <Field label={`Por bloque de ${block} planchas`} key={block}>
                        <Input
                          type="number"
                          min={0}
                          value={draft.config.accessories.perBlock[block]}
                          onChange={(value) =>
                            updateConfig({ accessories: { ...draft.config.accessories, perBlock: { ...draft.config.accessories.perBlock, [block]: Math.max(0, Number(value) || 0) } } })
                          }
                        />
                      </Field>
                    ))}
                  </div>
                )}

                <h3>Unidades</h3>
                <div className="dyn-grid" style={{ gridTemplateColumns: `90px 90px 110px repeat(${Math.max(1, draft.columns.length)}, minmax(70px, 1fr)) 44px` }}>
                  <span className="dyn-head">Desde</span>
                  <span className="dyn-head">Hasta</span>
                  <span className="dyn-head">¿Por unidad?</span>
                  {draft.columns.map((itemId) => (
                    <span className="dyn-head" key={itemId}>
                      {names[itemId] || itemId}
                    </span>
                  ))}
                  <span className="dyn-head" />
                  {draft.config.units.map((tier, index) => (
                    <div className="dyn-row" key={index} style={{ display: "contents" }}>
                      <input
                        className="input dyn-qty"
                        type="number"
                        min={1}
                        value={tier.min}
                        onChange={(event) =>
                          updateConfig({ units: draft.config.units.map((row, at) => (at === index ? { ...row, min: Math.max(1, Number(event.target.value) || 1) } : row)) })
                        }
                      />
                      <input
                        className="input dyn-qty"
                        type="number"
                        min={1}
                        value={tier.max}
                        onChange={(event) =>
                          updateConfig({ units: draft.config.units.map((row, at) => (at === index ? { ...row, max: Math.max(1, Number(event.target.value) || 1) } : row)) })
                        }
                      />
                      <label className="dyn-check-cell">
                        <input
                          type="checkbox"
                          checked={tier.perUnit}
                          onChange={(event) => updateConfig({ units: draft.config.units.map((row, at) => (at === index ? { ...row, perUnit: event.target.checked } : row)) })}
                        />
                        Sí
                      </label>
                      <CanjeItemsInputs
                        columns={draft.columns}
                        items={tier.items}
                        onChange={(items) => updateConfig({ units: draft.config.units.map((row, at) => (at === index ? { ...row, items } : row)) })}
                        testId={`input-units-${index}`}
                      />
                      <Btn variant="ghost" onClick={() => updateConfig({ units: draft.config.units.filter((_, at) => at !== index) })} title="Quitar tramo">
                        <X />
                      </Btn>
                    </div>
                  ))}
                </div>
                <Btn
                  variant="outline"
                  onClick={() => {
                    const last = draft.config.units[draft.config.units.length - 1];
                    const min = last ? last.max + 1 : 1;
                    updateConfig({ units: [...draft.config.units, { min, max: min, perUnit: false, items: {} }] });
                  }}
                >
                  <Plus /> Agregar tramo de unidades
                </Btn>
                <p className="form-hint">Sin tramos de unidades, las ventas por unidad no llevan canje con esta dinámica.</p>

                <h3>Minis (80/85 g)</h3>
                <div className="dyn-grid" style={{ gridTemplateColumns: `minmax(130px, 1.4fr) repeat(${Math.max(1, draft.columns.length)}, minmax(70px, 1fr))` }}>
                  <span className="dyn-head">Compra</span>
                  {draft.columns.map((itemId) => (
                    <span className="dyn-head" key={itemId}>
                      {names[itemId] || itemId}
                    </span>
                  ))}
                  {(["half", "full"] as const).map((kind) => (
                    <div className="dyn-row" key={kind} style={{ display: "contents" }}>
                      <span className="dyn-label">{kind === "half" ? "½ plancha (24 und)" : "1 plancha o más"}</span>
                      <CanjeItemsInputs
                        columns={draft.columns}
                        items={draft.config.minis[kind]}
                        onChange={(items) => updateConfig({ minis: { ...draft.config.minis, [kind]: items } })}
                        testId={`input-minis-${kind}`}
                      />
                    </div>
                  ))}
                </div>

                <h3>Vista previa: tramos que se guardarán en la Tabla Canjes</h3>
                {configErrors.length > 0 && (
                  <div className="stock-warning">
                    <AlertTriangle /> {configErrors.join(" ")}
                  </div>
                )}
                {preview.length ? (
                  <div className="dyn-preview" data-testid="dynamic-preview">
                    {preview.map((rule) => (
                      <div className="dyn-preview-row" key={rule.id}>
                        <span>{rule.name.replace(`${draftProgram.name} · `, "")}</span>
                        <strong>{describeItems(rule.items, names)}</strong>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="form-hint">Aún no da ningún canje: completa al menos un bloque, tramo de unidades o minis.</p>
                )}
                {!draft.isNew && (
                  <div className={`notice ${differences.length ? "" : "notice-ok"}`} data-testid="dynamic-differences">
                    <strong>{differences.length ? `Cambios en la Tabla Canjes (${differences.length})` : "Sin cambios en la Tabla Canjes"}</strong>
                    {differences.length ? (
                      <ul>
                        {differences.slice(0, 20).map((difference) => (
                          <li key={difference}>{difference}</li>
                        ))}
                        {differences.length > 20 && <li>… y {differences.length - 20} más.</li>}
                      </ul>
                    ) : (
                      <p>Los tramos actuales ya coinciden con estos bloques.</p>
                    )}
                  </div>
                )}
              </>
            )}
            <div className="modal-actions">
              <Btn variant="outline" onClick={() => setDraft(null)}>
                Cancelar
              </Btn>
              <Btn onClick={() => void save()} disabled={saving} testId="button-save-dynamic">
                <Check /> {saving ? "Guardando..." : "Guardar dinámica"}
              </Btn>
            </div>
          </div>
        </Modal>
      )}

      {itemsOpen && (
        <Modal title="Productos de canje" detail="Lo que se entrega en los canjes. Al crear uno, aparece en el stock de los almacenes que usen sus dinámicas." close={() => setItemsOpen(false)} className="modal-wide">
          <div className="dyn-items" data-testid="canje-items-modal">
            <div className="dyn-inline">
              <Input value={newItemName} onChange={setNewItemName} placeholder="Ej. Taza Todinno" testId="input-new-canje-item" />
              <Btn
                onClick={async () => {
                  if (!newItemName.trim()) return notify("Escribe el nombre del producto de canje.", true);
                  if (await saveItem({ name: newItemName.trim(), isNew: true })) setNewItemName("");
                }}
                testId="button-create-canje-item"
              >
                <Plus /> Crear
              </Btn>
            </div>
            <div className="module-table">
              <div className="module-table-row module-table-header cols-4">
                <span>Producto</span>
                <span>Código</span>
                <span>Estado</span>
                <span>Acciones</span>
              </div>
              {canjeCatalog.items.map((item) => (
                <article className="module-table-row cols-4" key={item.id}>
                  <span>
                    <strong>{item.name}</strong>
                  </span>
                  <span>
                    <small>{item.id}</small>
                  </span>
                  <span>
                    <StatusPill status={item.status} />
                  </span>
                  <span className="row-actions">
                    <Btn variant="ghost" onClick={() => void saveItem({ id: item.id, name: item.name, status: item.status === "ACTIVO" ? "INACTIVO" : "ACTIVO" })}>
                      {item.status === "ACTIVO" ? "Desactivar" : "Activar"}
                    </Btn>
                  </span>
                </article>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

function RedemptionRulesModule({
  user,
  productPrices,
  notify,
}: {
  user: AppUser;
  productPrices: ProductPrice[];
  notify: (message: string, error?: boolean) => void;
}) {
  const emptyRule = (): RedemptionRule => ({
    id: "",
    code: "",
    name: "",
    saleMode: "PLANCHAS",
    quantityBasis: "PLANCHAS",
    minQuantity: 1,
    maxQuantity: 1,
    minExclusive: false,
    repeatable: false,
    stepQuantity: null,
    eligibleSkus: [],
    accessory: "NINGUNO",
    items: {},
    validFrom: null,
    validTo: null,
    priority: 100,
    status: "ACTIVO",
  });
  const [rules, setRules] = useState<RedemptionRule[]>([]);
  const [editing, setEditing] = useState<RedemptionRule | null>(null);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);

  const authHeaders = {
    "Content-Type": "application/json",
    "x-admin-dni": user.dni,
    "x-admin-key": sessionAdminKey(user),
  };

  const load = async () => {
    try {
      const response = await fetch("/api/app-storage/redemption-rules");
      const payload = await response.json();
      if (!response.ok)
        throw new Error(payload.message || "No se pudieron cargar las Escalas de Canje.");
      setRules(Array.isArray(payload.rules) ? payload.rules : []);
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudieron cargar las Escalas de Canje.",
        true,
      );
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      const response = await fetch("/api/app-storage/redemption-rules", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ rule: editing }),
      });
      const payload = await response.json();
      if (!response.ok)
        throw new Error(payload.message || "No se pudo guardar la escala.");
      await load();
      setEditing(null);
      notify("Escala de Canje guardada.");
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo guardar la escala.",
        true,
      );
    } finally {
      setSaving(false);
    }
  };

  const remove = async (rule: RedemptionRule) => {
    if (!window.confirm(`¿Eliminar o desactivar ${rule.name}?`)) return;
    try {
      const response = await fetch(
        `/api/app-storage/redemption-rules/${encodeURIComponent(rule.id)}`,
        { method: "DELETE", headers: authHeaders },
      );
      const payload = await response.json();
      if (!response.ok)
        throw new Error(payload.message || "No se pudo eliminar la escala.");
      await load();
      notify(
        payload.preservedHistory
          ? "La escala ya fue usada y quedó INACTIVA para conservar el historial."
          : "Escala eliminada.",
      );
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo eliminar la escala.",
        true,
      );
    }
  };

  const visible = rules.filter((rule) =>
    matchesTableSearch(search, [
      rule.code,
      rule.name,
      rule.saleMode,
      rule.quantityBasis,
      rule.accessory,
      rule.status,
      rule.eligibleSkus.join(" "),
      canjeRequirementsLabel(rule.items),
    ]),
  );

  const rangeLabel = (rule: RedemptionRule) => {
    const unit = rule.quantityBasis === "UNITS" ? "und" : "planchas";
    if (rule.repeatable)
      return `Cada ${rule.stepQuantity || rule.minQuantity} ${unit}`;
    if (rule.maxQuantity == null)
      return `${rule.minExclusive ? ">" : "≥"} ${rule.minQuantity} ${unit}`;
    if (rule.minQuantity === rule.maxQuantity)
      return `${rule.minQuantity} ${unit}`;
    return `${rule.minQuantity}–${rule.maxQuantity} ${unit}`;
  };

  return (
    <section className="admin-module">
      <div className="admin-intro">
        <div>
          <span className="eyebrow">CATÁLOGO MAESTRO</span>
          <h2>Tabla Canjes</h2>
          <p>
            Define las escalas comerciales que utiliza el formulario de ventas.
            Las ventas guardan una copia de la escala aplicada para conservar el historial.
          </p>
        </div>
        <div className="page-actions">
          <Btn onClick={() => setEditing(emptyRule())}>
            <Plus /> Nueva escala
          </Btn>
        </div>
      </div>
      <section className="panel">
        <div className="panel-body sales-panel-body">
          <TableSearch
            value={search}
            onChange={setSearch}
            fields="Código, escala, modalidad, rango, producto elegible, bonificación, accesorio y estado."
            count={visible.length}
            total={rules.length}
          />
          {visible.length ? (
            <div className="module-table-wrap">
              <div className="module-table">
                <div className="module-table-row module-table-header cols-7">
                  <span>Código</span>
                  <span>Escala</span>
                  <span>Compra</span>
                  <span>Productos</span>
                  <span>Bonifica</span>
                  <span>Estado</span>
                  <span>Acciones</span>
                </div>
                {visible.map((rule) => (
                  <article className="module-table-row cols-7" key={rule.id}>
                    <span>
                      <strong>{rule.code}</strong>
                      <small>{rule.saleMode}</small>
                    </span>
                    <span>
                      <strong>{rule.name}</strong>
                      <small>
                        {programLabel(redemptionRuleProgram(rule))} ·{" "}
                        {rule.accessory === "NINGUNO" ? "Sin accesorio" : rule.accessory}
                      </small>
                    </span>
                    <span>
                      <strong>{rangeLabel(rule)}</strong>
                      <small>{rule.minExclusive ? "Límite inferior exclusivo" : "Límite incluido"}</small>
                    </span>
                    <span>
                      <strong>
                        {rule.eligibleSkus.length
                          ? `${rule.eligibleSkus.length} SKU(s)`
                          : "Todos los SKU"}
                      </strong>
                      <small>
                        {rule.eligibleSkus.length
                          ? rule.eligibleSkus.join(", ")
                          : "Sin restricción"}
                      </small>
                    </span>
                    <span>
                      <strong>{canjeRequirementsLabel(rule.items)}</strong>
                      <small>{rule.repeatable ? "Regla repetible" : "Aplicación única"}</small>
                    </span>
                    <span><StatusPill status={rule.status} /></span>
                    <span className="module-table-actions">
                      <Btn variant="outline" onClick={() => setEditing({ ...rule, eligibleSkus: [...rule.eligibleSkus], items: { ...rule.items } })}>
                        <Pencil /> Editar
                      </Btn>
                      <Btn variant="danger" onClick={() => void remove(rule)}>
                        <Trash2 /> Eliminar
                      </Btn>
                    </span>
                  </article>
                ))}
              </div>
            </div>
          ) : (
            <Empty title="No hay escalas" detail="Crea la primera Escala de Canje." />
          )}
        </div>
      </section>

      {editing && (
        <Modal
          title={editing.id ? "Editar Escala de Canje" : "Nueva Escala de Canje"}
          detail="Esta configuración será usada automáticamente por las ventas nuevas."
          close={() => setEditing(null)}
        >
          <div className="form-grid">
            <Field label="Código *">
              <Input
                value={editing.code}
                onChange={(value) => setEditing({ ...editing, code: value.toUpperCase().replace(/\s+/g, "_") })}
                placeholder="ESCALA_7"
              />
            </Field>
            <Field label="Nombre *">
              <Input
                value={editing.name}
                onChange={(value) => setEditing({ ...editing, name: value })}
                placeholder="Escala 7"
              />
            </Field>
            <SelectField
              label="Escala *"
              value={redemptionRuleProgram(editing)}
              onChange={(value) => setEditing({ ...editing, program: value as CanjeProgram })}
              items={sortedPrograms(canjePrograms())
                .filter((program) => !program.noCanje)
                .map((program) => ({ value: program.id, label: program.name }))}
            />
            <SelectField
              label="Tipo de venta *"
              value={editing.saleMode}
              onChange={(value) => setEditing({ ...editing, saleMode: value as RedemptionRule["saleMode"] })}
              items={[
                { value: "UNIDADES", label: "Unidades" },
                { value: "PLANCHAS", label: "Planchas" },
              ]}
            />
            <SelectField
              label="Medir por *"
              value={editing.quantityBasis}
              onChange={(value) => setEditing({ ...editing, quantityBasis: value as RedemptionRule["quantityBasis"] })}
              items={[
                { value: "UNITS", label: "Unidades" },
                { value: "PLANCHAS", label: "Planchas" },
              ]}
            />
            <Field label="Cantidad mínima *">
              <Input
                type="number"
                min={0}
                step={editing.quantityBasis === "PLANCHAS" ? 0.5 : 1}
                value={editing.minQuantity}
                onChange={(value) => setEditing({ ...editing, minQuantity: Number(value) || 0 })}
              />
            </Field>
            <Field label="Cantidad máxima">
              <Input
                type="number"
                min={0}
                step={editing.quantityBasis === "PLANCHAS" ? 0.5 : 1}
                value={editing.maxQuantity ?? ""}
                onChange={(value) =>
                  setEditing({
                    ...editing,
                    maxQuantity: value === "" ? null : Number(value),
                  })
                }
                placeholder="Vacío = sin máximo"
              />
            </Field>
            <SelectField
              label="Accesorio"
              value={editing.accessory}
              onChange={(value) => setEditing({ ...editing, accessory: value as RedemptionRule["accessory"] })}
              items={[
                { value: "NINGUNO", label: "Sin Mandil / Batea" },
                { value: "MANDIL", label: "Con Mandil" },
                { value: "BATEA", label: "Con Batea" },
              ]}
            />
            <SelectField
              label="Estado"
              value={editing.status}
              onChange={(value) => setEditing({ ...editing, status: value as Status })}
              items={[
                { value: "ACTIVO", label: "Activo" },
                { value: "INACTIVO", label: "Inactivo" },
              ]}
            />
            <Field label="Prioridad">
              <Input
                type="number"
                min={0}
                step={1}
                value={editing.priority}
                onChange={(value) => setEditing({ ...editing, priority: Math.max(0, Number(value) || 0) })}
              />
            </Field>
            <Field label="Vigencia desde">
              <Input
                type="date"
                value={editing.validFrom ? editing.validFrom.slice(0, 10) : ""}
                onChange={(value) => setEditing({ ...editing, validFrom: value || null })}
              />
            </Field>
            <Field label="Vigencia hasta">
              <Input
                type="date"
                value={editing.validTo ? editing.validTo.slice(0, 10) : ""}
                onChange={(value) => setEditing({ ...editing, validTo: value || null })}
              />
            </Field>
            <Field label="Regla repetible">
              <select
                className="select"
                value={editing.repeatable ? "SI" : "NO"}
                onChange={(event) => setEditing({ ...editing, repeatable: event.target.value === "SI" })}
              >
                <option value="NO">No</option>
                <option value="SI">Sí</option>
              </select>
            </Field>
            {editing.repeatable && (
              <Field label="Cada cuántas unidades/planchas">
                <Input
                  type="number"
                  min={0}
                  step={1}
                  value={editing.stepQuantity ?? ""}
                  onChange={(value) => setEditing({ ...editing, stepQuantity: value === "" ? null : Number(value) })}
                />
              </Field>
            )}
            <Field label="Mínimo exclusivo">
              <select
                className="select"
                value={editing.minExclusive ? "SI" : "NO"}
                onChange={(event) => setEditing({ ...editing, minExclusive: event.target.value === "SI" })}
              >
                <option value="NO">Incluye el mínimo (≥)</option>
                <option value="SI">Mayor que el mínimo (&gt;)</option>
              </select>
            </Field>
          </div>

          <Field label="Productos / SKU elegibles">
            <div className="check-list" style={{ maxHeight: 220, overflow: "auto" }}>
              {productPrices
                .filter((product) => product.status !== "INACTIVO")
                .map((product) => {
                  const checked = editing.eligibleSkus.includes(product.sku);
                  return (
                    <label className="check" key={product.sku}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(event) =>
                          setEditing({
                            ...editing,
                            eligibleSkus: event.target.checked
                              ? [...editing.eligibleSkus, product.sku]
                              : editing.eligibleSkus.filter((sku) => sku !== product.sku),
                          })
                        }
                      />
                      <span>{product.product} · {product.sku}</span>
                    </label>
                  );
                })}
            </div>
            <small>Sin selección = aplica a todos los productos compatibles con el tipo de venta.</small>
          </Field>

          <div className="form-grid">
            {redemptionItems
              .filter((item) => {
                const program = redemptionRuleProgram(editing);
                const used = programConfigItemIds(programConfigOf(program));
                const allowed = used.length ? used : baseRedemptionItemIds();
                return allowed.includes(item.id) || (Number(editing.items[item.id]) || 0) > 0;
              })
              .map((item) => (
              <Field key={item.id} label={item.label + " bonifica"}>
                <Input
                  type="number"
                  min={0}
                  step={1}
                  value={Math.max(0, Number(editing.items[item.id]) || 0)}
                  onChange={(value) =>
                    setEditing({
                      ...editing,
                      items: {
                        ...editing.items,
                        [item.id]: Math.max(0, Math.floor(Number(value) || 0)),
                      },
                    })
                  }
                />
              </Field>
            ))}
          </div>

          <div className="modal-actions">
            <Btn variant="outline" onClick={() => setEditing(null)}>Cancelar</Btn>
            <Btn disabled={saving} onClick={() => void save()}>
              {saving ? <RefreshCw className="spin" /> : <CheckCircle2 />}
              {saving ? "Guardando..." : "Guardar escala"}
            </Btn>
          </div>
        </Modal>
      )}
    </section>
  );
}

function AdminCanjesModule({
  onEdit,
  canjes,
  marketMap,
  users,
  onDelete,
  onCleanup,
  canCleanup,
  notify,
}: {
  onEdit: (record: AdminCanje) => void;
  canjes: AdminCanje[];
  marketMap: Record<string, Market>;
  users: AppUser[];
  onDelete: (canje: AdminCanje) => void;
  onCleanup: () => void;
  canCleanup: boolean;
  notify: (message: string, error?: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const [redemptionRules, setRedemptionRules] = useState<RedemptionRule[]>([]);
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/app-storage/redemption-rules")
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.message || "No se pudieron cargar las escalas.");
        if (!cancelled) setRedemptionRules(Array.isArray(payload.rules) ? payload.rules : []);
      })
      .catch(() => {
        if (!cancelled) setRedemptionRules([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const scaleForCanje = (canje: AdminCanje) => {
    if (!canje.sale) return null;
    return inferRedemptionRuleForSale(canje.sale, redemptionRules);
  };
  const visibleCanjes = canjes.filter((canje) => {
    const promoter = canje.promoterId
      ? users.find((current) => current.id === canje.promoterId)
      : undefined;
    return matchesTableSearch(search, [
      canje.canjeId,
      canje.status,
      canje.kind,
      canje.source === "sale" ? "Venta" : "Abastecimiento",
      canje.quantity,
      "unidades",
      formatDate(canje.date),
      canje.date,
      promoter?.name || canje.actorName,
      promoter?.dni,
      canje.actorName,
      marketMap[canje.marketId]?.name || "Mercado no identificado",
      canje.sale?.redemptionRuleName ||
        canje.sale?.redemptionRuleCode ||
        scaleForCanje(canje)?.name,
      canjeProductLabel(
        canje.canjeProductId,
        canje.canjeProductLabel ||
          canje.degustacionProductLabel ||
          canje.sale?.bonus ||
          (canje.itemId ? redemptionLabel(canje.itemId) : undefined),
      ),
    ]);
  });
  const exportCanjes = () => {
    downloadCsv(
      `canjes-${peruDateKey()}.csv`,
      ["Fecha", "Origen", "Mercado", "Escala", "Producto", "Cantidad", "Responsable"],
      canjes.map((canje) => [
        formatDate(canje.date),
        canje.source === "sale" ? "Venta" : "Movimiento",
        marketMap[canje.marketId]?.name || "Mercado",
        canje.sale?.redemptionRuleName ||
          canje.sale?.redemptionRuleCode ||
          scaleForCanje(canje)?.name ||
          "Histórico / sin clasificar",
        canjeProductLabel(
          canje.canjeProductId,
          canje.canjeProductLabel ||
            canje.degustacionProductLabel ||
            canje.sale?.bonus ||
            (canje.itemId ? redemptionLabel(canje.itemId) : undefined),
        ),
        canje.quantity,
        canje.actorName,
      ]),
    );
    notify("Reporte de canjes descargado");
  };
  return (
    <section className="admin-module">
      <div className="admin-intro">
        <div>
          <span className="eyebrow">GESTIÓN MANUAL</span>
          <h2>Canjes</h2>
          <p>
            Consulta los canjes asociados a ventas. El stock se administra exclusivamente desde Almacén.
          </p>
        </div>
        <div className="page-actions">
          <Btn variant="outline" onClick={exportCanjes}>
            <Download /> Descargar
          </Btn>
        </div>
      </div>
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>{canjes.length} canjes registrados</h2>
            <p>
              Solo se muestran canjes usados en ventas. Las recargas de stock no
              aparecen como canjes asignados.
            </p>
          </div>
        </div>
        <div className="panel-body sales-panel-body">
          <TableSearch
            value={search}
            onChange={setSearch}
            fields="Código, producto, responsable, DNI, mercado, origen, cantidad, fecha y estado."
            count={visibleCanjes.length}
            total={canjes.length}
          />
          {visibleCanjes.length ? (
            <div className="module-table-wrap">
              <div className="module-table">
                <div className="module-table-row module-table-header cols-8">
                  <span>Código</span>
                  <span>Escala</span>
                  <span>Producto</span>
                  <span>Responsable</span>
                  <span>Origen</span>
                  <span>Cantidad</span>
                  <span>Fecha</span>
                  <span>Acciones</span>
                </div>
                {visibleCanjes.map((canje) => {
                  const promoter = canje.promoterId
                    ? users.find((current) => current.id === canje.promoterId)
                    : undefined;
                  return (
                    <article
                      className="module-table-row cols-8"
                      key={`${canje.source}-${canje.canjeId}`}
                    >
                      <span>
                        <b className="module-table-id">{canje.canjeId}</b>
                        <small>{canje.status}</small>
                      </span>
                      <span>
                        <strong>
                          {canje.sale?.redemptionRuleName ||
                            canje.sale?.redemptionRuleCode ||
                            scaleForCanje(canje)?.name ||
                            "Histórico"}
                        </strong>
                        <small>
                          {canje.sale?.redemptionRuleCode ||
                            scaleForCanje(canje)?.code ||
                            "Sin ID de escala"}
                        </small>
                      </span>
                      <span>
                        <strong>
                          {canjeProductLabel(
                            canje.canjeProductId,
                            canje.canjeProductLabel ||
                              canje.degustacionProductLabel ||
                              canje.sale?.bonus ||
                              (canje.itemId
                                ? redemptionLabel(canje.itemId)
                                : undefined),
                          )}
                        </strong>
                        <small>
                          {marketMap[canje.marketId]?.name ||
                            "Mercado no identificado"}
                        </small>
                      </span>
                      <span>
                        <strong>{promoter?.name || canje.actorName}</strong>
                        <small>
                          {promoter?.dni
                            ? `DNI ${promoter.dni}`
                            : canje.actorName}
                        </small>
                      </span>
                      <span>
                        <strong>Venta</strong>
                        <small>{canje.kind}</small>
                      </span>
                      <span>
                        <strong>{canje.quantity}</strong>
                        <small>unidades</small>
                      </span>
                      <span>
                        <strong>{formatDate(canje.date)}</strong>
                      </span>
                      <span className="module-table-actions">
                        <Btn variant="outline" onClick={() => onEdit(canje)}>
                          <Pencil /> Editar
                        </Btn>
                        <Btn
                          variant="danger"
                          onClick={() => onDelete(canje)}
                          testId={`button-delete-canje-${canje.canjeId}`}
                        >
                          <Trash2 /> Eliminar
                        </Btn>
                      </span>
                    </article>
                  );
                })}
              </div>
            </div>
          ) : (
            <Empty
              title={
                canjes.length ? "No hay coincidencias" : "Aún no hay canjes"
              }
              detail="Los canjes aparecerán cuando una venta utilice stock de promotor."
            />
          )}
        </div>
      </section>
    </section>
  );
}

function DegustacionEditModal({
  record,
  onSave,
  close,
}: {
  record: InventoryMovement;
  onSave: (record: InventoryMovement) => Promise<boolean>;
  close: () => void;
}) {
  const initialProduct =
    record.degustacionProductId === "PANETON_85G"
      ? "PANETON_85G"
      : "PANETON_900G";
  const [productId, setProductId] = useState<"PANETON_900G" | "PANETON_85G">(
    initialProduct,
  );
  const [quantity, setQuantity] = useState(String(record.quantity ?? 0));
  const [saving, setSaving] = useState(false);
  const parsedQuantity = Number(quantity);
  const max = productId === "PANETON_900G" ? 2 : 8;
  const contactsPerUnit = productId === "PANETON_900G" ? 80 : 10;
  const valid =
    Number.isInteger(parsedQuantity) &&
    parsedQuantity >= 0 &&
    parsedQuantity <= max;

  return (
    <Modal
      title="Editar degustación"
      detail="El cambio restaura primero el consumo anterior y vuelve a descontar el nuevo valor desde el Almacén."
      close={close}
    >
      <div className="form-grid">
        <SelectField
          label="Presentación *"
          value={productId}
          onChange={(value) =>
            setProductId(value as "PANETON_900G" | "PANETON_85G")
          }
          items={[
            { value: "PANETON_900G", label: "Panetón 900 g" },
            { value: "PANETON_85G", label: "Panetón 85 g" },
          ]}
        />
        <Field label="Cantidad *">
          <Input
            type="number"
            min={0}
            max={max}
            step={1}
            value={quantity}
            onChange={(value) => setQuantity(value.replace(/\D/g, ""))}
          />
        </Field>
      </div>
      <div className="stock-callout">
        <Users />
        <div>
          <strong>{valid ? parsedQuantity * contactsPerUnit : 0} contactos</strong>
          <small>
            Máximo {max} · {contactsPerUnit} contactos por unidad
          </small>
        </div>
      </div>
      {!valid && (
        <p className="modal-error">
          Ingresa una cantidad entera entre 0 y {max}.
        </p>
      )}
      <div className="modal-actions">
        <Btn variant="outline" onClick={close}>Cancelar</Btn>
        <Btn
          disabled={!valid || saving}
          onClick={async () => {
            setSaving(true);
            const ok = await onSave({
              ...record,
              degustacionProductId: productId,
              degustacionProductLabel:
                productId === "PANETON_900G" ? "Panetón 900 g" : "Panetón 85 g",
              quantity: parsedQuantity,
            });
            setSaving(false);
            if (ok) close();
          }}
        >
          {saving ? "Guardando..." : "Guardar cambios"}
        </Btn>
      </div>
    </Modal>
  );
}

function AdminDegustacionesModule({
  onEdit,
  consumos,
  users,
  marketMap,
  closures,
  onDeleteConsumo,
}: {
  onEdit: (record: InventoryMovement) => void;
  consumos: InventoryMovement[];
  users: AppUser[];
  marketMap: Record<string, Market>;
  closures: SessionClosure[];
  onDeleteConsumo: (consumo: InventoryMovement) => void;
}) {
  const closureForConsumo = (consumo: InventoryMovement) => {
    const promoterId = consumo.promoterId || consumo.actorId;
    const consumoTime = new Date(consumo.date).getTime();
    return closures
      .filter(
        (closure) =>
          closure.promoterId === promoterId &&
          closure.marketId === consumo.marketId,
      )
      .map((closure) => ({
        closure,
        distance: Math.abs(new Date(closure.date).getTime() - consumoTime),
      }))
      .filter((item) => Number.isFinite(item.distance) && item.distance <= 12 * 60 * 60 * 1000)
      .sort((a, b) => a.distance - b.distance)[0]?.closure;
  };
  const [search, setSearch] = useState("");
  const visibleConsumos = consumos.filter((consumo) => {
    const promoter = users.find(
      (current) => current.id === (consumo.promoterId || consumo.actorId),
    );
    const market = marketMap[consumo.marketId];
    return matchesTableSearch(search, [
      consumo.id,
      promoter?.name || consumo.actorName || "Promotor no identificado",
      promoter?.dni,
      promoter?.roleLabel || promoter?.role,
      market?.name || "Mercado no identificado",
      market?.district,
      market?.province,
      market?.department,
      consumo.marketId,
      consumo.quantity,
      closureForConsumo(consumo)?.leads ?? 0,
      "unidades utilizadas",
      "leads",
      formatDate(consumo.date),
      consumo.date,
      consumo.status,
    ]);
  });
  return (
    <section className="admin-module">
      <div className="admin-intro">
        <div>
          <span className="eyebrow">CONTROL DE CAMPO</span>
          <h2>Degustaciones registradas</h2>
          <p>
            Consulta quién declaró cada degustación, dónde la realizó y cuántas
            unidades utilizó.
          </p>
        </div>
      </div>
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>{consumos.length} consumos registrados</h2>
            <p>Ordenados desde el más reciente hasta el más antiguo.</p>
          </div>

        </div>
        <div className="panel-body sales-panel-body">
          <TableSearch
            value={search}
            onChange={setSearch}
            fields="Código, promotor, DNI, rol, mercado, ubicación, cantidad, leads, fecha y estado."
            count={visibleConsumos.length}
            total={consumos.length}
          />
          {visibleConsumos.length ? (
            <div className="module-table-wrap">
              <div className="module-table">
                <div className="module-table-row module-table-header cols-8">
                  <span>Código</span>
                  <span>Promotor</span>
                  <span>Mercado</span>
                  <span>Ubicación</span>
                  <span>Panetones usados</span>
                  <span>Leads</span>
                  <span>Fecha y estado</span>
                  <span>Acciones</span>
                </div>
                {visibleConsumos.map((consumo) => {
                  const promoter = users.find(
                    (current) =>
                      current.id === (consumo.promoterId || consumo.actorId),
                  );
                  const market = marketMap[consumo.marketId];
                  return (
                    <article
                      className="module-table-row cols-8"
                      key={consumo.id}
                    >
                      <span>
                        <b className="module-table-id">{consumo.id}</b>
                      </span>
                      <span>
                        <strong>
                          {promoter?.name ||
                            consumo.actorName ||
                            "Promotor no identificado"}
                        </strong>
                        <small>
                          DNI {promoter?.dni || "—"} ·{" "}
                          {promoter?.roleLabel || promoter?.role || "Promotor"}
                        </small>
                      </span>
                      <span>
                        <strong>
                          {market?.name || "Mercado no identificado"}
                        </strong>
                      </span>
                      <span>
                        <strong>{market?.district || "—"}</strong>
                        <small>
                          {market
                            ? `${market.province} · ${market.department}`
                            : consumo.marketId}
                        </small>
                      </span>
                      <span>
                        <strong>{consumo.quantity}</strong>
                        <small>
                          {consumo.degustacionProductId === "PANETON_85G"
                            ? "Panetón 85 g"
                            : "Panetón 900 g"}
                        </small>
                      </span>
                      <span>
                        <strong>{closureForConsumo(consumo)?.leads ?? 0}</strong>
                        <small>leads registrados</small>
                      </span>
                      <span>
                        <strong>{formatDate(consumo.date)}</strong>
                        <small>{consumo.status}</small>
                      </span>
                      <span className="module-table-actions">
                        <Btn variant="outline" onClick={() => onEdit(consumo)}>
                          <Pencil /> Editar
                        </Btn>
                        <Btn
                          variant="danger"
                          onClick={() => onDeleteConsumo(consumo)}
                          testId={`button-delete-tasting-consumption-${consumo.id}`}
                        >
                          <Trash2 /> Eliminar
                        </Btn>
                      </span>
                    </article>
                  );
                })}
              </div>
            </div>
          ) : (
            <Empty
              title={
                consumos.length
                  ? "No hay coincidencias"
                  : "Aún no hay degustaciones utilizadas"
              }
              detail="Las cantidades declaradas por los promotores aparecerán aquí."
            />
          )}
        </div>
      </section>
    </section>
  );
}

function AssignmentModule({
  user,
  markets,
  users,
  clients,
  assignments,
  setAssignments,
  setUsers,
  notify,
}: {
  user: AppUser;
  markets: Market[];
  users: AppUser[];
  clients: Client[];
  assignments: PromoterAssignment[];
  setAssignments: (value: PromoterAssignment[]) => void;
  setUsers: (value: AppUser[]) => void;
  notify: (message: string, error?: boolean) => void;
}) {
  const promoters = users.filter(
    (user) => isZoneManagerRole(user.role) && user.status === "ACTIVO",
  );
  const activeMarkets = markets.filter((market) => market.status === "ACTIVO");
  const [selectedPromoterId, setSelectedPromoterId] = useState("");
  const [selectedMarketIds, setSelectedMarketIds] = useState<string[]>([]);
  const [selectedClientIds, setSelectedClientIds] = useState<string[]>([]);
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [marketSearch, setMarketSearch] = useState("");
  const selectedPromoter = promoters.find(
    (promoter) => promoter.id === selectedPromoterId,
  );
  const selectedIsCoordinator = selectedPromoter?.role === "COORDINADOR";
  const filteredPromoters = promoters.filter((promoter) =>
    `${promoter.name} ${promoter.dni}`
      .toLowerCase()
      .includes(employeeSearch.toLowerCase()),
  );
  const filteredMarkets = activeMarkets.filter((market) =>
    `${market.name} ${market.region || ""} ${market.department} ${market.province} ${market.district}`
      .toLowerCase()
      .includes(marketSearch.toLowerCase()),
  );
  const promoterOptions =
    selectedPromoter &&
    !filteredPromoters.some((promoter) => promoter.id === selectedPromoter.id)
      ? [selectedPromoter, ...filteredPromoters]
      : filteredPromoters;
  const assignmentFor = (promoterId: string) => {
    const promoter = promoters.find((item) => item.id === promoterId);
    return promoter
      ? assignments.find((assignment) =>
          assignmentMatchesUser(assignment, promoter),
        )
      : undefined;
  };
  const relationshipRows = promoters.flatMap<AssignmentRelationship>(
    (promoter) => {
      const saved = assignmentFor(promoter.id);
      const marketIds = saved
        ? saved.marketIds
        : promoter.marketId
          ? [promoter.marketId]
          : [];
      return marketIds.flatMap<AssignmentRelationship>((marketId) => {
        const isCoordinator = promoter.role === "COORDINADOR";
        const marketClients = clients.filter(
          (client) =>
            client.marketId === marketId &&
            client.status === "ACTIVO" &&
            (isCoordinator || !saved || saved.clientIds.includes(client.id)),
        );
        return marketClients.length
          ? marketClients.map((client) => ({
              key: `${promoter.id}-${marketId}-${client.id}`,
              promoter,
              marketId,
              client,
            }))
          : [
              {
                key: `${promoter.id}-${marketId}-empty`,
                promoter,
                marketId,
                client: null,
              },
            ];
      });
    },
  );
  const selectPromoter = (promoterId: string) => {
    setSelectedPromoterId(promoterId);
    const promoter = promoters.find((item) => item.id === promoterId);
    const saved = assignmentFor(promoterId);
    const marketIds =
      saved?.marketIds || (promoter?.marketId ? [promoter.marketId] : []);
    setSelectedMarketIds(
      marketIds.filter((marketId) =>
        markets.some((market) => market.id === marketId),
      ),
    );
    if (promoter?.role === "COORDINADOR") {
      setSelectedClientIds([]);
    } else {
      setSelectedClientIds(
        saved?.clientIds ||
          clients
            .filter(
              (client) =>
                marketIds.includes(client.marketId) && client.status === "ACTIVO",
            )
            .map((client) => client.id),
      );
    }
  };
  const toggleMarket = (marketId: string) => {
    const enabled = selectedMarketIds.includes(marketId);
    setSelectedMarketIds(
      enabled
        ? selectedMarketIds.filter((id) => id !== marketId)
        : [...selectedMarketIds, marketId],
    );
    if (enabled)
      setSelectedClientIds(
        selectedClientIds.filter(
          (clientId) =>
            clients.find((client) => client.id === clientId)?.marketId !==
            marketId,
        ),
      );
  };
  const toggleClient = (clientId: string) =>
    setSelectedClientIds(
      selectedClientIds.includes(clientId)
        ? selectedClientIds.filter((id) => id !== clientId)
        : [...selectedClientIds, clientId],
    );
  const toggleAllClients = (marketId: string) => {
    const marketClientIds = clients
      .filter(
        (client) => client.marketId === marketId && client.status === "ACTIVO",
      )
      .map((client) => client.id);
    const allSelected =
      marketClientIds.length > 0 &&
      marketClientIds.every((clientId) => selectedClientIds.includes(clientId));
    setSelectedClientIds(
      allSelected
        ? selectedClientIds.filter(
            (clientId) => !marketClientIds.includes(clientId),
          )
        : Array.from(new Set([...selectedClientIds, ...marketClientIds])),
    );
  };
  const saveAssignment = async () => {
    if (!selectedPromoterId) {
      notify("Selecciona un promotor o coordinador para asignar", true);
      return;
    }
    if (!selectedMarketIds.length) {
      notify("Selecciona al menos un mercado", true);
      return;
    }
    if (!selectedIsCoordinator && !selectedClientIds.length) {
      notify("Selecciona al menos un cliente", true);
      return;
    }
    const assignment: PromoterAssignment = {
      promoterId: selectedPromoterId,
      promoterDni: selectedPromoter?.dni,
      marketIds: selectedMarketIds,
      clientIds: selectedIsCoordinator ? [] : selectedClientIds,
      updatedAt: new Date().toISOString(),
    };
    try {
      const response = await fetch(APP_STORAGE_ASSIGNMENTS, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-dni": user.dni,
          "x-admin-key": sessionAdminKey(user),
        },
        body: JSON.stringify({ assignment }),
      });
      const payload = (await response.json()) as {
        message?: string;
        assignments?: PromoterAssignment[];
        assignment?: PromoterAssignment;
        snapshot?: Partial<CloudSnapshot>;
      };
      if (!response.ok)
        throw new Error(payload.message || "No se pudo guardar la asignación");

      const nextAssignments = Array.isArray(payload.assignments)
        ? payload.assignments
        : [
            ...assignments.filter(
              (item) =>
                !selectedPromoter ||
                !assignmentMatchesUser(item, selectedPromoter),
            ),
            payload.assignment || assignment,
          ];
      setAssignments(nextAssignments);
      writeStore("bt-promoter-assignments", nextAssignments);

      if (Array.isArray(payload.snapshot?.users)) {
        setUsers(payload.snapshot.users);
        writeStore("bt-users", payload.snapshot.users);
      } else {
        setUsers(
          users.map((current) =>
            current.id === selectedPromoterId
              ? { ...current, marketId: selectedMarketIds[0] }
              : current,
          ),
        );
      }

      notify(
        `Asignación guardada en DigitalOcean para ${selectedPromoter?.name || "el usuario"}`,
      );
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo guardar la asignación.",
        true,
      );
    }
  };
  const clearAssignment = async () => {
    if (!selectedPromoterId) {
      notify(
        "Selecciona un promotor o coordinador para quitar su asignación",
        true,
      );
      return;
    }
    const assignment: PromoterAssignment = {
      promoterId: selectedPromoterId,
      promoterDni: selectedPromoter?.dni,
      marketIds: [],
      clientIds: [],
      updatedAt: new Date().toISOString(),
    };
    try {
      const response = await fetch(APP_STORAGE_ASSIGNMENTS, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-dni": user.dni,
          "x-admin-key": sessionAdminKey(user),
        },
        body: JSON.stringify({ assignment }),
      });
      const payload = (await response.json()) as {
        message?: string;
        assignments?: PromoterAssignment[];
        snapshot?: Partial<CloudSnapshot>;
      };
      if (!response.ok)
        throw new Error(payload.message || "No se pudo retirar la asignación");

      const nextAssignments = Array.isArray(payload.assignments)
        ? payload.assignments
        : [
            ...assignments.filter(
              (item) =>
                !selectedPromoter ||
                !assignmentMatchesUser(item, selectedPromoter),
            ),
            assignment,
          ];
      setAssignments(nextAssignments);
      writeStore("bt-promoter-assignments", nextAssignments);

      if (Array.isArray(payload.snapshot?.users)) {
        setUsers(payload.snapshot.users);
        writeStore("bt-users", payload.snapshot.users);
      } else {
        setUsers(
          users.map((current) =>
            current.id === selectedPromoterId
              ? { ...current, marketId: undefined }
              : current,
          ),
        );
      }
      setSelectedMarketIds([]);
      setSelectedClientIds([]);
      notify(
        `Asignación retirada en DigitalOcean para ${selectedPromoter?.name || "el promotor"}`,
      );
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo retirar la asignación.",
        true,
      );
    }
  };
  return (
    <section className="assignment-module">
      <div className="assignment-intro">
        <div>
          <span className="eyebrow">COBERTURA DE CAMPO</span>
          <h2>Asignar mercados y clientes</h2>
          <p>
            Define exactamente qué puede visitar cada promotor o coordinador. La
            asignación se valida y guarda directamente en la BBDD central.
          </p>
        </div>
        <div className="assignment-counter">
          <strong>
            {
              assignments.filter(
                (assignment) => assignment.marketIds.length > 0,
              ).length
            }
          </strong>
          <small>promotores con asignación</small>
        </div>
      </div>
      <div className="assignment-grid">
        <section className="panel assignment-card">
          <div className="panel-header">
            <div>
              <h2>1. Elige un promotor</h2>
              <p>{promoters.length} promotores activos disponibles.</p>
            </div>
            <Users />
          </div>
          <div className="panel-body">
            <div className="assignment-search">
              <label>Buscar empleado</label>
              <div className="search-wrap">
                <Search />
                <Input
                  value={employeeSearch}
                  onChange={setEmployeeSearch}
                  placeholder="Nombre o DNI"
                  testId="input-search-employees"
                />
              </div>
            </div>
            <SelectField
              label="Promotor *"
              value={selectedPromoterId}
              onChange={selectPromoter}
              items={promoterOptions.map((promoter) => ({
                value: promoter.id,
                label: `${promoter.name} · DNI ${promoter.dni}`,
              }))}
              placeholder={
                filteredPromoters.length
                  ? "Seleccionar promotor"
                  : "No hay coincidencias"
              }
            />
            {selectedPromoter && (
              <div className="assignment-person">
                <span className="record-icon">
                  <UserRound />
                </span>
                <div>
                  <strong>{selectedPromoter.name}</strong>
                  <small>
                    {selectedPromoter.dni} · {selectedPromoter.role}
                  </small>
                </div>
                <StatusPill status={selectedPromoter.status} />
              </div>
            )}
            <div className="assignment-subtitle">
              <strong>Mercados asignados</strong>
              <small>Puede trabajar en uno o varios mercados.</small>
            </div>
            {activeMarkets.length ? (
              <details className="assignment-dropdown">
                <summary>
                  <span>Seleccionar mercados</span>
                  <strong>
                    {selectedMarketIds.length
                      ? `${selectedMarketIds.length} mercado${selectedMarketIds.length === 1 ? "" : "s"} seleccionado${selectedMarketIds.length === 1 ? "" : "s"}`
                      : "Ningún mercado seleccionado"}
                  </strong>
                </summary>
                <div className="assignment-dropdown-menu">
                  <div className="assignment-search">
                    <label>Buscar mercado</label>
                    <div className="search-wrap">
                      <Search />
                      <Input
                        value={marketSearch}
                        onChange={setMarketSearch}
                        placeholder="Nombre, región o distrito"
                        testId="input-search-markets-assignment"
                      />
                    </div>
                  </div>
                  <div className="assignment-dropdown-head">
                    <small>
                      {filteredMarkets.length} de {activeMarkets.length}{" "}
                      mercados activos
                    </small>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setSelectedMarketIds(
                          Array.from(
                            new Set([
                              ...selectedMarketIds,
                              ...filteredMarkets.map((market) => market.id),
                            ]),
                          ),
                        )
                      }
                      disabled={!filteredMarkets.length}
                    >
                      Seleccionar resultados
                    </button>
                  </div>
                  <div className="assignment-check-list">
                    {filteredMarkets.length ? (
                      filteredMarkets.map((market) => (
                        <label
                          className={`assignment-check ${selectedMarketIds.includes(market.id) ? "selected" : ""}`}
                          key={market.id}
                        >
                          <input
                            type="checkbox"
                            checked={selectedMarketIds.includes(market.id)}
                            onChange={() => toggleMarket(market.id)}
                          />
                          <span>
                            <strong>{market.name}</strong>
                            <small>
                              {market.region || market.department} ·{" "}
                              {market.district}
                            </small>
                          </span>
                        </label>
                      ))
                    ) : (
                      <p className="assignment-empty">
                        No hay mercados que coincidan con la búsqueda.
                      </p>
                    )}
                  </div>
                </div>
              </details>
            ) : (
              <Empty
                title="No hay mercados activos"
                detail="Actualiza primero el catálogo de Mercados."
              />
            )}
          </div>
        </section>
        <section className="panel assignment-card">
          <div className="panel-header">
            <div>
              <h2>2. {selectedIsCoordinator ? "Clientes del mercado" : "Elige sus clientes"}</h2>
              <p>
                {selectedIsCoordinator
                  ? "Para Coordinador, los clientes se habilitan automáticamente según sus mercados."
                  : `${selectedClientIds.length} clientes seleccionados.`}
              </p>
            </div>
            <Store />
          </div>
          <div className="panel-body assignment-client-panel-body">
            {selectedIsCoordinator ? (
              selectedMarketIds.length ? (
                <div className="assignment-coordinator-scope">
                  <div className="notice">
                    <strong>Coordinador: asignación por mercado</strong>
                    <p>
                      No necesitas seleccionar clientes. Al guardar, podrá visualizar automáticamente
                      todos los clientes, usuarios, ventas, marcaciones, canjes y degustaciones
                      relacionados con los mercados seleccionados.
                    </p>
                  </div>
                  <div className="assignment-client-groups">
                    {selectedMarketIds.map((marketId) => {
                      const market = markets.find((item) => item.id === marketId);
                      const marketClients = clients.filter(
                        (client) =>
                          client.marketId === marketId &&
                          client.status === "ACTIVO",
                      );
                      return (
                        <div className="assignment-client-group" key={marketId}>
                          <div className="assignment-group-head">
                            <div>
                              <strong>{market?.name || "Mercado"}</strong>
                              <small>{marketClients.length} clientes activos incluidos automáticamente</small>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <Empty
                  title="Selecciona un mercado"
                  detail="El Coordinador tendrá acceso automático a todos los clientes de los mercados seleccionados."
                />
              )
            ) : selectedMarketIds.length ? (
              <div className="assignment-client-groups">
                {selectedMarketIds.map((marketId) => {
                  const market = markets.find((item) => item.id === marketId);
                  const marketClients = clients.filter(
                    (client) =>
                      client.marketId === marketId &&
                      client.status === "ACTIVO",
                  );
                  const allSelected =
                    marketClients.length > 0 &&
                    marketClients.every((client) =>
                      selectedClientIds.includes(client.id),
                    );
                  return (
                    <div className="assignment-client-group" key={marketId}>
                      <div className="assignment-group-head">
                        <div>
                          <strong>{market?.name || "Mercado"}</strong>
                          <small>
                            {marketClients.length} clientes activos ·{" "}
                            {
                              marketClients.filter((client) =>
                                selectedClientIds.includes(client.id),
                              ).length
                            }{" "}
                            seleccionados
                          </small>
                        </div>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => toggleAllClients(marketId)}
                        >
                          {allSelected ? "Quitar todos" : "Seleccionar todos"}
                        </button>
                      </div>
                      {marketClients.length ? (
                        marketClients.map((client) => (
                          <label className="assignment-client" key={client.id}>
                            <input
                              type="checkbox"
                              checked={selectedClientIds.includes(client.id)}
                              onChange={() => toggleClient(client.id)}
                            />
                            <span>
                              <strong>{client.name}</strong>
                              <small>
                                {client.code}
                                {client.phone ? ` · ${client.phone}` : ""}
                              </small>
                            </span>
                          </label>
                        ))
                      ) : (
                        <p className="assignment-empty">
                          No hay clientes activos en este mercado.
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <Empty
                title="Selecciona un mercado"
                detail="Aquí aparecerán sus clientes para asignarlos al promotor."
              />
            )}
          </div>
        </section>
      </div>
      <div className="assignment-actions">
        <Btn
          variant="danger"
          onClick={clearAssignment}
          disabled={!selectedPromoterId}
        >
          Quitar asignación
        </Btn>
        <Btn
          onClick={saveAssignment}
          disabled={
            !selectedPromoterId ||
            !selectedMarketIds.length ||
            (!selectedIsCoordinator && !selectedClientIds.length)
          }
          testId="button-save-assignment"
        >
          <CheckCircle2 /> Guardar asignación
        </Btn>
      </div>
      <section className="panel assignment-summary">
        <div className="panel-header">
          <div>
            <h2>Resumen de relaciones</h2>
            <p>Tiendas y clientes vinculados a cada promotor por mercado.</p>
          </div>
          <div className="assignment-summary-count">
            <strong>
              {relationshipRows.filter((row) => row.client).length}
            </strong>
            <small>relaciones activas</small>
          </div>
        </div>
        <div className="panel-body">
          {relationshipRows.length ? (
            <div className="module-table-wrap">
              <div className="module-table">
                <div className="module-table-row module-table-header cols-4">
                  <span>Promotor</span>
                  <span>Mercado</span>
                  <span>Tienda / cliente</span>
                  <span>Estado</span>
                </div>
                {relationshipRows.map((row) => (
                  <div className="module-table-row cols-4" key={row.key}>
                    <span>
                      <strong>{row.promoter.name}</strong>
                      <small>
                        DNI {row.promoter.dni} ·{" "}
                        {row.promoter.roleLabel || row.promoter.role}
                      </small>
                    </span>
                    <span>
                      <strong>
                        {markets.find((market) => market.id === row.marketId)
                          ?.name || "Mercado no identificado"}
                      </strong>
                      <small>
                        {markets.find((market) => market.id === row.marketId)
                          ?.district || "—"}
                      </small>
                    </span>
                    <span>
                      {row.client ? (
                        <>
                          <strong>{row.client.name}</strong>
                          <small>
                            {row.client.code}
                            {row.client.phone ? ` · ${row.client.phone}` : ""}
                          </small>
                        </>
                      ) : (
                        <>
                          <strong className="assignment-unassigned">
                            Sin clientes asignados
                          </strong>
                          <small>
                            Selecciona clientes para habilitar la visita.
                          </small>
                        </>
                      )}
                    </span>
                    <span>
                      <StatusPill
                        status={row.client ? row.client.status : "INACTIVO"}
                      />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <Empty
              title="Aún no hay relaciones asignadas"
              detail="Selecciona un promotor, mercados y clientes para ver el resumen."
            />
          )}
        </div>
      </section>
    </section>
  );
}

function LegacySalesDashboard({
  sales,
  markets,
  onViewSales,
  onExport,
}: {
  sales: Sale[];
  markets: Market[];
  onViewSales: () => void;
  onExport: () => void;
}) {
  const rows = useMemo(
    () => aggregateSalesByRegionCity(sales, markets),
    [sales, markets],
  );
  const totals = rows.reduce(
    (result, row) => ({
      soles: result.soles + row.soles,
      units: result.units + row.units,
      kilos: result.kilos + row.kilos,
    }),
    { soles: 0, units: 0, kilos: 0 },
  );
  const maxSoles = Math.max(...rows.map((row) => row.soles), 1);
  return (
    <div className="sales-dashboard">
      <div className="dashboard-heading">
        <div>
          <span className="eyebrow">RESUMEN DE VENTAS</span>
          <h2>Ventas por región y ciudad</h2>
          <p>Consolidado de todos los pedidos registrados en la campaña.</p>
        </div>
        <div className="page-actions">
          <Btn variant="outline" onClick={onExport}>
            <Download /> Descargar resumen
          </Btn>
          <Btn onClick={onViewSales}>Ver ventas</Btn>
        </div>
      </div>
      <div className="dashboard-kpis">
        <article className="dashboard-kpi">
          <span className="dashboard-kpi-icon orange">
            <ShoppingBag />
          </span>
          <div>
            <small>VENTAS EN SOLES</small>
            <strong>{formatSoles(totals.soles)}</strong>
            <p>{sales.length} pedidos registrados</p>
          </div>
        </article>
        <article className="dashboard-kpi">
          <span className="dashboard-kpi-icon blue">
            <PackageCheck />
          </span>
          <div>
            <small>VENTAS EN UNIDADES</small>
            <strong>{totals.units.toLocaleString("es-PE")}</strong>
            <p>Unidades vendidas</p>
          </div>
        </article>
        <article className="dashboard-kpi">
          <span className="dashboard-kpi-icon green">
            <MapPin />
          </span>
          <div>
            <small>VENTA EN KILOS</small>
            <strong>{formatKilos(totals.kilos)}</strong>
            <p>Peso estimado vendido</p>
          </div>
        </article>
        <article className="dashboard-kpi">
          <span className="dashboard-kpi-icon navy">
            <Users />
          </span>
          <div>
            <small>REGIÓN · CIUDAD</small>
            <strong>{rows.length}</strong>
            <p>Zonas con ventas</p>
          </div>
        </article>
      </div>
      <div className="sales-dashboard-grid">
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Ventas en soles por zona</h2>
              <p>Las zonas están ordenadas de mayor a menor facturación.</p>
            </div>
          </div>
          <div className="panel-body">
            {rows.length ? (
              <div className="sales-bars">
                {rows.slice(0, 8).map((row) => (
                  <div className="sales-bar" key={row.key}>
                    <div className="sales-bar-label">
                      <strong>
                        {row.region} · {row.city}
                      </strong>
                      <b>{formatSoles(row.soles)}</b>
                    </div>
                    <div className="sales-bar-track">
                      <span
                        style={{
                          width: `${Math.max(4, (row.soles / maxSoles) * 100)}%`,
                        }}
                      />
                    </div>
                    <small>
                      {row.units.toLocaleString("es-PE")} unidades ·{" "}
                      {formatKilos(row.kilos)} · {row.salesCount} pedido
                      {row.salesCount === 1 ? "" : "s"}
                    </small>
                  </div>
                ))}
              </div>
            ) : (
              <Empty
                title="Aún no hay ventas"
                detail="El dashboard se actualizará al registrar el primer pedido."
              />
            )}
          </div>
        </section>
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Detalle por región · ciudad</h2>
              <p>Ventas acumuladas por cada zona.</p>
            </div>
          </div>
          <div className="panel-body dashboard-table-wrap">
            {rows.length ? (
              <div className="dashboard-table">
                <div className="dashboard-table-row header">
                  <span>Región · Ciudad</span>
                  <span>Ventas (S/)</span>
                  <span>Unidades</span>
                  <span>Kilos</span>
                </div>
                {rows.map((row) => (
                  <div className="dashboard-table-row" key={row.key}>
                    <strong>
                      {row.region} · {row.city}
                    </strong>
                    <b>{formatSoles(row.soles)}</b>
                    <span>{row.units.toLocaleString("es-PE")}</span>
                    <span>{formatKilos(row.kilos)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <Empty
                title="Sin datos para mostrar"
                detail="Registra ventas para ver el consolidado."
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function WarehouseStockSummary() {
  const [warehouses,setWarehouses]=useState<Warehouse[]>([]);
  useEffect(()=>{void fetch("/api/app-storage/warehouses").then(async r=>{const p=await r.json();if(r.ok)setWarehouses(Array.isArray(p.warehouses)?p.warehouses:[]);}).catch(()=>setWarehouses([]));},[]);
  return <section className="panel"><div className="panel-header"><div><h2>Stock actual de Almacenes</h2><p>Existencias centralizadas. Los promotores ya no administran stock personal.</p></div></div><div className="panel-body summary-table-wrap">{warehouses.length?<div className="stock-reconciliation-table"><div className="stock-reconciliation-row header"><span>Almacén</span><span>Panetón 900 g</span><span>Panetón 85 g</span><span>Avena</span><span>Batea</span><span>Mandil</span><span>Spaghetti</span><span>Canjes de zona</span></div>{warehouses.map(w=><div className="stock-reconciliation-row" key={w.id}><div><strong>{w.name}</strong><small>{w.department} · {w.province} · {w.district}</small></div><span>{Number(w.stock?.PANETON_900G)||0}</span><span>{Number(w.stock?.PANETON_85G)||0}</span><span>{Number(w.stock?.AVENA)||0}</span><span>{Number(w.stock?.BATEA)||0}</span><span>{Number(w.stock?.MANDIL)||0}</span><span>{Number(w.stock?.SPAGHETTI)||0}</span><span>{redemptionItemsForWarehouse(w).filter(item=>!["AVENA","BATEA","MANDIL","SPAGHETTI"].includes(item.id)).map(item=>`${item.label}: ${Number(w.stock?.[item.id])||0}`).join(" · ")||"—"}</span></div>)}</div>:<Empty title="Sin almacenes" detail="No hay existencias de almacén disponibles."/>}</div></section>;
}

function SalesDashboard({
  sales,
  markets,
  users,
  movements,
  productPrices = [],
  onViewSales,
  onExport,
}: {
  sales: Sale[];
  markets: Market[];
  users: AppUser[];
  movements: InventoryMovement[];
  productPrices?: ProductPrice[];
  onViewSales: () => void;
  onExport: () => void;
}) {
  const regionRows = useMemo(
    () => aggregateSalesByRegion(sales, markets),
    [sales, markets],
  );
  const marketRows = useMemo(
    () => aggregateSalesByMarket(sales, markets),
    [sales, markets],
  );
  const promoterRows = useMemo(
    () => aggregateSalesByPromoter(sales, users),
    [sales, users],
  );
  const brandRows = useMemo(
    () => aggregateSalesByBrand(sales, productPrices),
    [sales, productPrices],
  );
  const presentationRows = useMemo(
    () => aggregateSalesByPresentation(sales, productPrices),
    [sales, productPrices],
  );
  const maxPresentationUnits = Math.max(
    ...presentationRows.map((row) => row.units),
    1,
  );
  const totals = sales.reduce(
    (result, sale) => ({
      soles: result.soles + (Number(sale.amountSoles) || 0),
      units: result.units + (Number(sale.units) || 0),
      kilos: result.kilos + saleWeightKg(sale),
    }),
    { soles: 0, units: 0, kilos: 0 },
  );
  const maxRegionSoles = Math.max(...regionRows.map((row) => row.soles), 1);
  const totalBrandUnits = brandRows.reduce((sum, row) => sum + row.units, 0);
  let pieOffset = 0;
  const brandColors = [
    "#d85b2b",
    "#2b6d9c",
    "#3f9670",
    "#e4a83d",
    "#7565a8",
    "#8c9aa9",
  ];
  const pieSegments = brandRows.map((row, index) => {
    const start = pieOffset;
    pieOffset += totalBrandUnits ? (row.units / totalBrandUnits) * 100 : 0;
    return `${brandColors[index % brandColors.length]} ${start}% ${pieOffset}%`;
  });
  const pieStyle = {
    background: pieSegments.length
      ? `conic-gradient(${pieSegments.join(", ")})`
      : "conic-gradient(#dfe6ee 0 100%)",
  };
  return (
    <div className="sales-dashboard">
      <div className="dashboard-heading">
        <div>
          <span className="eyebrow">RESUMEN DE VENTAS</span>
          <h2>Desempeño de la campaña</h2>
          <p>
            Consolidado de todos los pedidos registrados por región, mercado,
            promotor y marca.
          </p>
        </div>
        <div className="page-actions">
          <Btn variant="outline" onClick={onExport}>
            <Download /> Descargar resumen
          </Btn>
          <Btn onClick={onViewSales}>Ver ventas</Btn>
        </div>
      </div>
      <div className="dashboard-kpis">
        <article className="dashboard-kpi">
          <span className="dashboard-kpi-icon orange">
            <ShoppingBag />
          </span>
          <div>
            <small>VENTA EN SOLES</small>
            <strong>{formatSoles(totals.soles)}</strong>
            <p>{sales.length} pedidos registrados</p>
          </div>
        </article>
        <article className="dashboard-kpi">
          <span className="dashboard-kpi-icon blue">
            <PackageCheck />
          </span>
          <div>
            <small>VENTA EN UNIDADES</small>
            <strong>{totals.units.toLocaleString("es-PE")}</strong>
            <p>Unidades vendidas</p>
          </div>
        </article>
        <article className="dashboard-kpi">
          <span className="dashboard-kpi-icon green">
            <MapPin />
          </span>
          <div>
            <small>VENTA EN KILOS</small>
            <strong>{formatKilos(totals.kilos)}</strong>
            <p>Peso estimado vendido</p>
          </div>
        </article>
      </div>
      <div className="summary-sections">
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Mejores Promotores</h2>
              <p>Ordenados por venta total en soles.</p>
            </div>
          </div>
          <div className="panel-body">
            {promoterRows.length ? (
              <div className="promoter-ranking">
                {promoterRows.slice(0, 5).map((row, index) => (
                  <div className="promoter-ranking-row" key={row.key}>
                    <span className="ranking-position">{index + 1}</span>
                    <div>
                      <strong>{row.label}</strong>
                      <small>
                        {row.subtitle} · {row.units.toLocaleString("es-PE")}{" "}
                        unidades · {formatKilos(row.kilos)}
                      </small>
                    </div>
                    <b>{formatSoles(row.soles)}</b>
                  </div>
                ))}
              </div>
            ) : (
              <Empty
                title="Aún no hay promotores con ventas"
                detail="El ranking aparecerá con los primeros pedidos."
              />
            )}
          </div>
        </section>
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Detalle por Marcas</h2>
              <p>Distribución de unidades vendidas por marca.</p>
            </div>
          </div>
          <div className="panel-body brand-pie-layout">
            {brandRows.length ? (
              <>
                <div
                  className="brand-pie"
                  style={pieStyle}
                  aria-label="Distribución de ventas por marca"
                >
                  <span>
                    {totalBrandUnits.toLocaleString("es-PE")}
                    <small>unidades</small>
                  </span>
                </div>
                <div className="brand-legend">
                  {brandRows.map((row, index) => (
                    <div className="brand-legend-row" key={row.key}>
                      <span
                        className="brand-swatch"
                        style={{
                          background: brandColors[index % brandColors.length],
                        }}
                      />
                      <div>
                        <strong>{row.label}</strong>
                        <small>
                          {row.units.toLocaleString("es-PE")} unidades ·{" "}
                          {formatSoles(row.soles)}
                        </small>
                      </div>
                      <b>
                        {totalBrandUnits
                          ? `${((row.units / totalBrandUnits) * 100).toFixed(1)}%`
                          : "0%"}
                      </b>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <Empty
                title="Sin detalle por marcas"
                detail="El pastel aparecerá al registrar ventas."
              />
            )}
          </div>
        </section>
      </div>
      <section className="panel presentation-chart-panel">
        <div className="panel-header">
          <div>
            <h2>Detalle por Presentación</h2>
            <p>Unidades vendidas agrupadas por la presentación del producto registrada en Marcas.</p>
          </div>
        </div>
        <div className="panel-body">
          {presentationRows.length ? (
            <div className="presentation-bars">
              {presentationRows.map((row) => (
                <div className="presentation-bar-item" key={row.presentation}>
                  <div className="presentation-bar-value">
                    <strong>{row.units.toLocaleString("es-PE")}</strong>
                    <small>unidades</small>
                  </div>
                  <div className="presentation-bar-stage">
                    <span
                      style={{
                        height: `${Math.max(
                          8,
                          (row.units / maxPresentationUnits) * 100,
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="presentation-bar-label">
                    <strong>{row.presentation}</strong>
                    <small>
                      {row.products.size} producto{row.products.size === 1 ? "" : "s"} ·{" "}
                      {formatSoles(row.soles)}
                    </small>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Empty
              title="Sin detalle por presentación"
              detail="El gráfico aparecerá cuando existan ventas relacionadas al catálogo Marcas."
            />
          )}
        </div>
      </section>
      <div className="summary-sections">
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Resumen por Región</h2>
              <p>Ventas agrupadas por la región de cada mercado.</p>
            </div>
          </div>
          <div className="panel-body">
            {regionRows.length ? (
              <div className="summary-list">
                {regionRows.map((row, index) => (
                  <div className="summary-row" key={row.key}>
                    <div className="summary-row-head">
                      <strong>
                        {index + 1}. {row.label}
                      </strong>
                      <b>{formatSoles(row.soles)}</b>
                    </div>
                    <div className="summary-track">
                      <span
                        style={{
                          width: `${Math.max(4, (row.soles / maxRegionSoles) * 100)}%`,
                        }}
                      />
                    </div>
                    <small>
                      {row.units.toLocaleString("es-PE")} unidades ·{" "}
                      {formatKilos(row.kilos)} · {row.salesCount} pedido
                      {row.salesCount === 1 ? "" : "s"}
                    </small>
                  </div>
                ))}
              </div>
            ) : (
              <Empty
                title="Aún no hay ventas"
                detail="El resumen por región se actualizará con el primer pedido."
              />
            )}
          </div>
        </section>
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Resumen por Mercados</h2>
              <p>Resultado acumulado de cada mercado.</p>
            </div>
          </div>
          <div className="panel-body summary-table-wrap">
            {marketRows.length ? (
              <div className="summary-table">
                <div className="summary-table-row header">
                  <span>Mercado</span>
                  <span>Ventas (S/)</span>
                  <span>Unidades</span>
                  <span>Kilos</span>
                </div>
                {marketRows.map((row) => (
                  <div className="summary-table-row" key={row.key}>
                    <div>
                      <strong>{row.label}</strong>
                      <small>{row.subtitle}</small>
                    </div>
                    <b>{formatSoles(row.soles)}</b>
                    <span>{row.units.toLocaleString("es-PE")}</span>
                    <span>{formatKilos(row.kilos)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <Empty
                title="Sin mercados con ventas"
                detail="Los mercados aparecerán aquí al registrar pedidos."
              />
            )}
          </div>
        </section>
      </div>
      <WarehouseStockSummary />

    </div>
  );
}

/**
 * Resumen del día para el coordinador (solo lectura): totales de sus mercados,
 * quién falta marcar entrada, su equipo y ventas por mercado. Usa solo los datos
 * que el servidor ya envía para su alcance.
 */
function CoordinatorToday({
  markets,
  promoters,
  sales,
  attendance,
  onOpen,
}: {
  markets: Market[];
  promoters: AppUser[];
  sales: Sale[];
  attendance: Attendance[];
  onOpen: (tab: string) => void;
}) {
  const now = new Date();
  const today = attendanceDay(now);
  const todaySales = sales.filter((sale) => attendanceDay(sale.date) === today);
  const todayAttendance = attendance.filter((item) => attendanceDay(item.date) === today);
  const amount = todaySales.reduce((total, sale) => total + (Number(sale.amountSoles) || 0), 0);
  const planchas = todaySales
    .filter((sale) => sale.mode === "PLANCHAS")
    .reduce((total, sale) => total + (Number(sale.planchas) || 0), 0);
  const looseUnits = todaySales
    .filter((sale) => sale.mode !== "PLANCHAS")
    .reduce((total, sale) => total + (Number(sale.units) || 0), 0);
  const withCanje = todaySales.filter((sale) => effectiveSaleBonus(sale)).length;
  const team = promoters
    .filter((person) => person.status === "ACTIVO" && isPromoterRole(person.role))
    .map((person) => {
      const own = todayAttendance
        .filter((item) => item.promoterId === person.id || (item.promoterDni && item.promoterDni === person.dni))
        .sort((first, second) => new Date(first.date).getTime() - new Date(second.date).getTime());
      const latest = own[own.length - 1];
      const firstEntry = own.find((item) => item.type === "ENTRADA");
      const ownSales = todaySales.filter((sale) => sale.promoterId === person.id);
      const marketId = latest?.marketId || person.marketId || "";
      return {
        person,
        market: markets.find((market) => market.id === marketId)?.name || "—",
        entry: firstEntry ? limaTime(firstEntry.date) : "—",
        state: latest?.type === "ENTRADA" ? "En jornada" : latest?.type === "SALIDA" ? "Salió" : "Sin marcar",
        salesCount: ownSales.length,
        salesAmount: ownSales.reduce((total, sale) => total + (Number(sale.amountSoles) || 0), 0),
      };
    })
    .sort((first, second) => second.salesAmount - first.salesAmount);
  const working = team.filter((row) => row.state === "En jornada").length;
  const missing = team.filter((row) => row.state === "Sin marcar");
  const byMarket = markets
    .map((market) => ({
      market,
      amount: todaySales
        .filter((sale) => sale.marketId === market.id)
        .reduce((total, sale) => total + (Number(sale.amountSoles) || 0), 0),
    }))
    .sort((first, second) => second.amount - first.amount);
  const maxMarket = Math.max(1, ...byMarket.map((row) => row.amount));
  const hour = now.toLocaleTimeString("es-PE", { hour: "numeric", minute: "2-digit", timeZone: "America/Lima" });
  return (
    <section className="role-today" data-testid="coordinator-today" aria-label="Resumen de hoy">
      <p className="role-scope">
        {markets.length
          ? `Solo lectura · Tus mercados: ${markets.map((market) => market.name).join(", ")}`
          : "Aún no tienes mercados asignados. Pide al analista que te asigne."}
      </p>
      <div className="role-kpis">
        <div>
          <span>Ventas de hoy</span>
          <strong>{formatSoles(amount)}</strong>
          <small>{todaySales.length} venta{todaySales.length === 1 ? "" : "s"}</small>
        </div>
        <div>
          <span>Planchas</span>
          <strong>{planchas}</strong>
          <small>+ {looseUnits} unidades sueltas</small>
        </div>
        <div>
          <span>Ventas con canje</span>
          <strong>{withCanje}</strong>
          <small>de {todaySales.length} hoy</small>
        </div>
        <div>
          <span>En jornada ahora</span>
          <strong>
            {working} de {team.length}
          </strong>
          <small className={missing.length ? "warn" : ""}>
            {missing.length ? `${missing.length} sin marcar entrada` : "Todos marcaron"}
          </small>
        </div>
      </div>

      {missing.length > 0 && (
        <div className="role-attention">
          <h2>Requiere atención</h2>
          <p className="role-alert warn">
            <Clock3 />
            <span>
              <strong>{missing.map((row) => row.person.name).join(", ")}</strong>{" "}
              {missing.length === 1 ? "no ha" : "no han"} marcado entrada hoy (son las {hour}).
            </span>
          </p>
        </div>
      )}

      <div className="role-grid">
        <div className="role-card">
          <div className="role-card-head">
            <h2>Equipo de hoy</h2>
            <button type="button" className="ph-link" onClick={() => onOpen("marcaciones")}>
              Ver marcaciones
            </button>
          </div>
          {team.length ? (
            <div className="role-table-wrap">
              <table className="role-table">
                <thead>
                  <tr>
                    <th>Promotor</th>
                    <th>Mercado</th>
                    <th>Entrada</th>
                    <th>Estado</th>
                    <th className="num">Ventas</th>
                    <th className="num">Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {team.map((row) => (
                    <tr key={row.person.id}>
                      <td><strong>{row.person.name}</strong></td>
                      <td>{row.market}</td>
                      <td>{row.entry}</td>
                      <td>
                        <span className={`ph-chip ${row.state === "En jornada" ? "ok" : row.state === "Sin marcar" ? "warn" : ""}`}>
                          {row.state}
                        </span>
                      </td>
                      <td className="num">{row.salesCount}</td>
                      <td className="num"><strong>{formatSoles(row.salesAmount)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="ph-empty">No hay promotores asignados a tus mercados.</p>
          )}
        </div>
        <div className="role-card">
          <div className="role-card-head">
            <h2>Ventas por mercado hoy</h2>
            <button type="button" className="ph-link" onClick={() => onOpen("ventas")}>
              Ver ventas
            </button>
          </div>
          {byMarket.length ? (
            <div className="role-bars">
              {byMarket.map((row) => (
                <div className="role-bar" key={row.market.id}>
                  <span>{row.market.name}</span>
                  <div className="role-bar-track" aria-hidden="true">
                    <div style={{ width: `${Math.round((row.amount / maxMarket) * 100)}%` }} />
                  </div>
                  <strong>{formatSoles(row.amount)}</strong>
                </div>
              ))}
            </div>
          ) : (
            <p className="ph-empty">No tienes mercados asignados. Pide al analista que te asigne.</p>
          )}
        </div>
      </div>
    </section>
  );
}

function CoordinatorApp({
  user,
  markets,
  users,
  clients,
  sales,
  attendance,
  closures,
  movements,
  assignments,
  productPrices,
  notify,
}: {
  user: AppUser;
  markets: Market[];
  users: AppUser[];
  clients: Client[];
  sales: Sale[];
  attendance: Attendance[];
  closures: SessionClosure[];
  movements: InventoryMovement[];
  assignments: PromoterAssignment[];
  productPrices: ProductPrice[];
  notify: (message: string, error?: boolean) => void;
}) {
  const [tab, setTab] = useState("inicio");
  const [salesCascade, setSalesCascade] = useState<CascadeFilter>(emptyCascade);
  const [attendanceCascade, setAttendanceCascade] = useState<CascadeFilter>(emptyCascade);
  const assignment = assignments.find((item) =>
    assignmentMatchesUser(item, user),
  );
  const allowedMarketIds = new Set(
    assignment?.marketIds?.length
      ? assignment.marketIds
      : user.marketId
        ? [user.marketId]
        : [],
  );
  const allowedMarkets = markets.filter((market) =>
    allowedMarketIds.has(market.id),
  );
  // Para COORDINADOR, el mercado asignado define todo su alcance.
  // Los clientIds de su asignación no restringen la visualización:
  // ve todos los clientes pertenecientes a sus mercados.
  const allowedClients = clients.filter((client) =>
    allowedMarketIds.has(client.marketId),
  );
  const allowedClientIds = new Set(allowedClients.map((client) => client.id));
  const userMarketIds = (current: AppUser) => {
    const currentAssignment = assignments.find((item) =>
      assignmentMatchesUser(item, current),
    );
    return currentAssignment?.marketIds?.length
      ? currentAssignment.marketIds
      : current.marketId
        ? [current.marketId]
        : [];
  };
  const allowedUsers = users.filter(
    (current) =>
      !isArchivedUser(current) &&
      userMarketIds(current).some((marketId) => allowedMarketIds.has(marketId)),
  );
  const allowedSales = sales.filter(
    (sale) =>
      allowedMarketIds.has(sale.marketId) &&
      allowedClientIds.has(sale.clientId),
  );
  const allowedAttendance = attendance.filter(
    (item) =>
      allowedMarketIds.has(item.marketId) &&
      (!item.clientId || allowedClientIds.has(item.clientId)),
  );
  const allowedClosures = closures.filter((item) =>
    allowedMarketIds.has(item.marketId),
  );
  const allowedMovements = movements.filter((item) =>
    allowedMarketIds.has(item.marketId),
  );
  const allowedCanjes = allowedSales.filter((sale) => Boolean(effectiveSaleBonus(sale)));
  const allowedDegustaciones = allowedMovements.filter(
    (movement) => movement.kind === "DEGUSTACION",
  );
  const allowedAssignments = assignments.filter((item) => {
    const promoter = users.find((current) =>
      assignmentMatchesUser(item, current),
    );
    return Boolean(
      promoter &&
        isPromoterRole(promoter.role) &&
        item.marketIds.some((marketId) => allowedMarketIds.has(marketId)),
    );
  });
  const marketMap = Object.fromEntries(
    allowedMarkets.map((market) => [market.id, market]),
  );
  const clientMap = Object.fromEntries(
    allowedClients.map((client) => [client.id, client]),
  );
  const userMap = Object.fromEntries(
    users.map((current) => [current.id, current]),
  );
  const allowedWarehouseIds = allowedMarkets
    .map((market) => market.warehouseId)
    .filter((id): id is string => Boolean(id));
  // Filtros en cascada: solo sobre lo que ya le corresponde al coordinador.
  const filteredSales = allowedSales.filter((sale) => matchesCascade(salesCascade, sale, marketMap));
  const filteredAttendance = allowedAttendance.filter((item) => matchesCascade(attendanceCascade, item, marketMap));
  const automaticClosuresAllowed = allowedClosures.filter((closure) => closure.automatic || closure.closureType === "AUTOMATICO");
  const filteredClosures = automaticClosuresAllowed.filter((closure) => matchesCascade(attendanceCascade, closure, marketMap));

  const allowedTabs = [
    ["inicio", "Resumen"],
    ["mercados", "Mercados"],
    ["almacen", "Almacén"],
    ["clientes", "Clientes"],
    ["canjes", "Canjes"],
    ["degustacion", "Degustación"],
    ["asignaciones", "Asignaciones"],
    ["ventas", "Ventas"],
    ["marcaciones", "Marcaciones"],
  ];

  const exportMarkets = () => {
    downloadCsv(
      `mercados-coordinador-${peruDateKey()}.csv`,
      ["Código", "Mercado", "Región", "Departamento", "Provincia", "Distrito", "Almacén"],
      allowedMarkets.map((market) => [
        market.id,
        market.name,
        market.region || "",
        market.department,
        market.province,
        market.district,
        market.warehouseId || "",
      ]),
    );
    notify("Mercados descargados");
  };
  const exportClients = () => {
    downloadCsv(
      `clientes-coordinador-${peruDateKey()}.csv`,
      ["Código", "Cliente", "Categoría", "Mercado", "Estado"],
      allowedClients.map((client) => [
        client.code,
        client.name,
        client.category || "",
        marketMap[client.marketId]?.name || "",
        client.status,
      ]),
    );
    notify("Clientes descargados");
  };
  const exportSales = () => {
    downloadCsv(
      `ventas-coordinador-${peruDateKey()}.csv`,
      [
        "Código",
        "Fecha",
        "Promotor",
        "Rol",
        "Cliente",
        "Nombre cliente final",
        "Mercado",
        "Unidades",
        "Planchas",
        "Total",
        "Canje",
        "Link foto boleta",
        "Link foto canje",
      ],
      filteredSales.map((sale) => {
        const promoter = userMap[sale.promoterId];
        return [
          sale.id,
          formatDate(sale.date),
          promoter?.name || "No identificado",
          sale.promoterRoleLabel ||
            promoter?.roleLabel ||
            sale.promoterRole ||
            promoter?.role ||
            "",
          clientMap[sale.clientId]?.name || "",
          sale.finalClientName || "",
          marketMap[sale.marketId]?.name || "",
          sale.units,
          sale.planchas || 0,
          formatSoles(sale.amountSoles),
          sale.bonus || "",
          photoExportLink(sale.receiptPhoto),
          photoExportLink(sale.exchangePhoto),
        ];
      }),
    );
    notify("Ventas descargadas");
  };
  const exportCanjes = () => {
    downloadCsv(
      `canjes-coordinador-${peruDateKey()}.csv`,
      ["Venta", "Fecha", "Promotor", "Mercado", "Cliente", "Escala", "Canje", "Cantidad", "Foto"],
      allowedCanjes.map((sale) => [
        sale.id,
        formatDate(sale.date),
        userMap[sale.promoterId]?.name || "No identificado",
        marketMap[sale.marketId]?.name || "",
        clientMap[sale.clientId]?.name || "",
        sale.redemptionRuleName || sale.redemptionRuleCode || "Histórico",
        effectiveSaleBonus(sale) || "",
        effectiveSaleRedemptionCount(sale) || 1,
        photoExportLink(sale.exchangePhoto),
      ]),
    );
    notify("Canjes descargados");
  };
  const exportDegustacion = () => {
    downloadCsv(
      `degustacion-coordinador-${peruDateKey()}.csv`,
      ["Código", "Fecha", "Promotor", "Mercado", "Producto", "Cantidad", "Contactos"],
      allowedDegustaciones.map((movement) => {
        const productId = movement.degustacionProductId || "PANETON_900G";
        const quantity = Math.max(0, Number(movement.quantity) || 0);
        const leads = productId === "PANETON_85G" ? quantity * 10 : quantity * 80;
        return [
          movement.id,
          formatDate(movement.date),
          userMap[movement.promoterId || movement.actorId]?.name || "No identificado",
          marketMap[movement.marketId]?.name || "",
          productId === "PANETON_85G" ? "Panetón 85 g" : "Panetón 900 g",
          quantity,
          leads,
        ];
      }),
    );
    notify("Degustación descargada");
  };
  const exportAssignments = () => {
    downloadCsv(
      `asignaciones-coordinador-${peruDateKey()}.csv`,
      ["Promotor", "DNI", "Rol", "Mercados", "Clientes"],
      allowedAssignments.map((item) => {
        const promoter = users.find((current) =>
          assignmentMatchesUser(item, current),
        );
        return [
          promoter?.name || "No identificado",
          promoter?.dni || item.promoterDni || "",
          promoter?.roleLabel || promoter?.role || "",
          item.marketIds.map((id) => marketMap[id]?.name || id).join(" | "),
          item.clientIds.map((id) => clientMap[id]?.name || id).join(" | "),
        ];
      }),
    );
    notify("Asignaciones descargadas");
  };
  const exportAttendance = () => {
    downloadCsv(
      `marcaciones-coordinador-${peruDateKey()}.csv`,
      ["Código", "Fecha", "Promotor", "DNI", "Tipo", "Mercado", "Cliente", "Estado", "Foto"],
      filteredAttendance.map((item) => {
        const promoter = userMap[item.promoterId];
        return [
          item.id,
          formatDate(item.date),
          promoter?.name || "No identificado",
          promoter?.dni || "",
          item.type,
          marketMap[item.marketId]?.name || "",
          item.clientId ? clientMap[item.clientId]?.name || item.clientId : "",
          item.status,
          photoExportLink(item.photo),
        ];
      }),
    );
    notify("Marcaciones descargadas");
  };

  const DownloadAction = ({ onClick }: { onClick: () => void }) => (
    <Btn variant="outline" onClick={onClick}>
      <Download /> Descargar
    </Btn>
  );

  return (
    <main className="workspace">
      {/* Saludo y "Solo lectura" están en la barra superior. */}
      <nav className="tabs" aria-label="Módulos">
        {allowedTabs.map(([value, label]) => (
          <button
            key={value}
            className={`tab ${tab === value ? "active" : ""}`}
            onClick={() => setTab(value)}
            data-testid={`tab-coordinator-${value}`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "inicio" && (
        <CoordinatorToday
          markets={allowedMarkets}
          promoters={allowedUsers}
          sales={allowedSales}
          attendance={allowedAttendance}
          onOpen={setTab}
        />
      )}
      {tab === "inicio" && (
        <SalesDashboard
          sales={allowedSales}
          markets={allowedMarkets}
          users={allowedUsers}
          movements={allowedMovements}
          productPrices={productPrices}
          onViewSales={() => setTab("ventas")}
          onExport={exportSales}
        />
      )}

      {tab === "almacen" && (
        <WarehouseCatalog
          notify={notify}
          user={user}
          readOnly
          allowedWarehouseIds={allowedWarehouseIds}
        />
      )}

      {tab === "mercados" && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Mercados</h2>
              <p>Consulta de mercados asignados. Sin permisos de edición.</p>
            </div>
            <DownloadAction onClick={exportMarkets} />
          </div>
          <div className="panel-body">
            <div className="data-table">
              <div className="table-row header">
                <span>Mercado</span><span>Región</span><span>Departamento</span><span>Provincia</span><span>Distrito</span>
              </div>
              {allowedMarkets.map((market) => (
                <div className="table-row" key={market.id}>
                  <span><strong>{market.name}</strong><small>{market.id}</small></span>
                  <span>{market.region || "—"}</span>
                  <span>{market.department}</span>
                  <span>{market.province}</span>
                  <span>{market.district}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {tab === "clientes" && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Clientes</h2>
              <p>Consulta de clientes de tus mercados.</p>
            </div>
            <DownloadAction onClick={exportClients} />
          </div>
          <div className="panel-body">
            <div className="record-list">
              {allowedClients.map((client) => (
                <article className="record" key={client.id}>
                  <span className="record-icon"><Store /></span>
                  <div className="record-main">
                    <strong>{client.name}</strong>
                    <small>{client.code} · Categoría: {client.category || "SIN CATEGORÍA"}</small>
                    <em><MapPin /> {marketMap[client.marketId]?.name || "Mercado"}</em>
                  </div>
                  <StatusPill status={client.status} />
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      {tab === "canjes" && (
        <section className="panel">
          <div className="panel-header">
            <div><h2>Canjes</h2><p>Consulta de canjes registrados en tus zonas.</p></div>
            <DownloadAction onClick={exportCanjes} />
          </div>
          <div className="panel-body">
            <div className="record-list">
              {allowedCanjes.map((sale) => (
                <article className="record" key={sale.id}>
                  <span className="record-icon"><Gift /></span>
                  <div className="record-main">
                    <strong>{effectiveSaleBonus(sale)}</strong>
                    <small>{userMap[sale.promoterId]?.name || "Promotor"} · {clientMap[sale.clientId]?.name || "Cliente"}</small>
                    <em>{marketMap[sale.marketId]?.name || "Mercado"} · {formatDate(sale.date)}</em>
                  </div>
                  <StatusPill status={sale.status} />
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      {tab === "degustacion" && (
        <section className="panel">
          <div className="panel-header">
            <div><h2>Degustación</h2><p>Consulta de consumos registrados en tus zonas.</p></div>
            <DownloadAction onClick={exportDegustacion} />
          </div>
          <div className="panel-body">
            <div className="record-list">
              {allowedDegustaciones.map((movement) => {
                const productId = movement.degustacionProductId || "PANETON_900G";
                const quantity = Math.max(0, Number(movement.quantity) || 0);
                return (
                  <article className="record" key={movement.id}>
                    <span className="record-icon"><PackageCheck /></span>
                    <div className="record-main">
                      <strong>{productId === "PANETON_85G" ? "Panetón 85 g" : "Panetón 900 g"} · {quantity}</strong>
                      <small>{userMap[movement.promoterId || movement.actorId]?.name || "Promotor"}</small>
                      <em>{marketMap[movement.marketId]?.name || "Mercado"} · {formatDate(movement.date)}</em>
                    </div>
                    <StatusPill status={movement.status} />
                  </article>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {tab === "asignaciones" && (
        <section className="panel">
          <div className="panel-header">
            <div><h2>Asignaciones</h2><p>Consulta de asignaciones de promotores en tus zonas.</p></div>
            <DownloadAction onClick={exportAssignments} />
          </div>
          <div className="panel-body">
            <div className="record-list">
              {allowedAssignments.map((item) => {
                const promoter = users.find((current) =>
                  assignmentMatchesUser(item, current),
                );
                return (
                  <article className="record" key={item.promoterId}>
                    <span className="record-icon"><UserRound /></span>
                    <div className="record-main">
                      <strong>{promoter?.name || "Promotor no identificado"}</strong>
                      <small>{promoter?.dni || item.promoterDni || ""} · {promoter?.roleLabel || promoter?.role || ""}</small>
                      <em>{item.marketIds.map((id) => marketMap[id]?.name || id).join(" · ")}</em>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {tab === "ventas" && (
        <section className="panel">
          <div className="panel-header">
            <div><h2>Ventas</h2><p>Consulta de ventas de tus zonas.</p></div>
            <DownloadAction onClick={exportSales} />
          </div>
          <div className="panel-body">
            <CascadeFilterBar value={salesCascade} onChange={setSalesCascade} markets={allowedMarkets} clients={allowedClients}
              users={users} records={allowedSales} shown={filteredSales.length} total={allowedSales.length} noun="ventas" testId="filters-sales" />
            <div className="record-list">
              {filteredSales.map((sale) => (
                <article className="record" key={sale.id}>
                  <span className="record-icon"><ShoppingBag /></span>
                  <div className="record-main">
                    <strong>{clientMap[sale.clientId]?.name || "Cliente"}</strong>
                    <small>{userMap[sale.promoterId]?.name || "Promotor"} · {sale.mode}</small>
                    <em>{marketMap[sale.marketId]?.name || "Mercado"} · {formatSoles(sale.amountSoles)} · {formatDate(sale.date)}</em>
                    <div className="record-photos">
                      <PhotoThumbnail label="Boleta" src={sale.receiptPhoto} />
                      {sale.exchangePhoto && <PhotoThumbnail label="Canje" src={sale.exchangePhoto} />}
                    </div>
                  </div>
                  <StatusPill status={sale.status} />
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      {tab === "marcaciones" && (
        <section className="panel">
          <div className="panel-header">
            <div><h2>Marcaciones</h2><p>Consulta de entradas y salidas de tus zonas.</p></div>
            <DownloadAction onClick={exportAttendance} />
          </div>
          <div className="panel-body">
            <CascadeFilterBar value={attendanceCascade} onChange={setAttendanceCascade} markets={allowedMarkets} clients={allowedClients}
              users={users} records={[...allowedAttendance, ...automaticClosuresAllowed]}
              shown={filteredAttendance.length + filteredClosures.length} total={allowedAttendance.length + automaticClosuresAllowed.length}
              noun="marcaciones" testId="filters-attendance" />
            <div className="record-list">
              {filteredAttendance.map((item) => (
                <article className="record" key={item.id}>
                  <span className="record-icon"><MapPin /></span>
                  <div className="record-main">
                    <strong>{item.type} · {userMap[item.promoterId]?.name || "Promotor"}</strong>
                    <small>{item.clientId ? clientMap[item.clientId]?.name || "Cliente" : "Sin cliente"} · {marketMap[item.marketId]?.name || "Mercado"}</small>
                    <em>{formatDate(item.date)}</em>
                  </div>
                  <StatusPill status={item.status} />
                </article>
              ))}
              {filteredClosures.map((closure) => (
                <article className="record" key={closure.id}>
                  <span className="record-icon"><CheckCircle2 /></span>
                  <div className="record-main">
                    <strong>Cierre automático · {userMap[closure.promoterId]?.name || "Promotor"}</strong>
                    <small>{marketMap[closure.marketId]?.name || "Mercado"}</small>
                    <em>{formatDate(closure.date)}</em>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}
    </main>
  );
}

const MAPBOX_GL_VERSION = "3.33.0";
let mapboxLoader: Promise<any> | null = null;

function loadMapboxGl() {
  if (mapboxLoader) return mapboxLoader;
  mapboxLoader = new Promise((resolve, reject) => {
    const existing = (window as any).mapboxgl;
    if (existing) {
      resolve(existing);
      return;
    }

    if (!document.querySelector('link[data-mapbox-gl="true"]')) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = `https://api.mapbox.com/mapbox-gl-js/v${MAPBOX_GL_VERSION}/mapbox-gl.css`;
      css.dataset.mapboxGl = "true";
      document.head.appendChild(css);
    }

    const currentScript = document.querySelector<HTMLScriptElement>(
      'script[data-mapbox-gl="true"]',
    );
    if (currentScript) {
      currentScript.addEventListener("load", () =>
        resolve((window as any).mapboxgl),
      );
      currentScript.addEventListener("error", () =>
        reject(new Error("No se pudo cargar Mapbox GL JS.")),
      );
      return;
    }

    const script = document.createElement("script");
    script.src = `https://api.mapbox.com/mapbox-gl-js/v${MAPBOX_GL_VERSION}/mapbox-gl.js`;
    script.async = true;
    script.dataset.mapboxGl = "true";
    script.onload = () => resolve((window as any).mapboxgl);
    script.onerror = () => reject(new Error("No se pudo cargar Mapbox GL JS."));
    document.head.appendChild(script);
  });
  return mapboxLoader;
}

const analystTabGroups = [
  { id: "operacion", label: "OPERACIÓN" },
  { id: "catalogos", label: "CATÁLOGOS" },
  { id: "logistica", label: "LOGÍSTICA Y EQUIPO" },
] as const;
const analystTabGroupOf: Record<string, string> = {
  inicio: "operacion",
  ventas: "operacion",
  marcaciones: "operacion",
  canjes: "operacion",
  degustacion: "operacion",
  "aprobaciones-trade": "operacion",
  mercados: "catalogos",
  clientes: "catalogos",
  usuarios: "catalogos",
  marcas: "catalogos",
  categorias: "catalogos",
  "tabla-canjes": "catalogos",
  dinamicas: "catalogos",
  almacen: "logistica",
  traslados: "logistica",
  asignaciones: "logistica",
};

/**
 * Resumen del día para Admin / Analista (y Supervisor, Trade): totales, avisos con
 * acción directa y accesos rápidos a las ventanas de alta que ya existen.
 * Solo lee datos que el panel ya cargó; no guarda nada por su cuenta.
 */
function AnalystToday({
  canEdit,
  markets,
  users,
  assignments,
  sales,
  attendance,
  warehouses,
  pendingTradeApprovals,
  onTab,
  onCreate,
}: {
  canEdit: boolean;
  markets: Market[];
  users: AppUser[];
  assignments: PromoterAssignment[];
  sales: Sale[];
  attendance: Attendance[];
  warehouses: Warehouse[];
  pendingTradeApprovals: number;
  onTab: (tab: string) => void;
  onCreate: (what: "market" | "client" | "user" | "sale") => void;
}) {
  const today = attendanceDay(new Date());
  const todaySales = sales.filter((sale) => attendanceDay(sale.date) === today);
  const amount = todaySales.reduce((total, sale) => total + (Number(sale.amountSoles) || 0), 0);
  const planchas = todaySales
    .filter((sale) => sale.mode === "PLANCHAS")
    .reduce((total, sale) => total + (Number(sale.planchas) || 0), 0);
  const looseUnits = todaySales
    .filter((sale) => sale.mode !== "PLANCHAS")
    .reduce((total, sale) => total + (Number(sale.units) || 0), 0);
  const withCanje = todaySales.filter((sale) => effectiveSaleBonus(sale)).length;
  const noCanjeToday = todaySales.filter((sale) => sale.punoWithoutCanje).length;
  const activePromoters = users.filter(
    (person) => person.status === "ACTIVO" && !isArchivedUser(person) && isPromoterRole(person.role),
  );
  const todayAttendance = attendance.filter((item) => attendanceDay(item.date) === today);
  const latestOf = (person: AppUser) =>
    todayAttendance
      .filter((item) => item.promoterId === person.id || (item.promoterDni && item.promoterDni === person.dni))
      .sort((first, second) => new Date(second.date).getTime() - new Date(first.date).getTime())[0];
  const working = activePromoters.filter((person) => latestOf(person)?.type === "ENTRADA").length;
  const withoutEntry = activePromoters.filter((person) => !latestOf(person)).length;
  const activeMarkets = markets.filter((market) => market.status === "ACTIVO");
  const marketsWithoutWarehouse = activeMarkets.filter(
    (market) =>
      !market.warehouseId &&
      !warehouses.some((warehouse) => (warehouse.marketIds || []).includes(market.id)),
  );
  const coordinatorsWithoutMarkets = users.filter((person) => {
    if (person.role !== "COORDINADOR" || person.status !== "ACTIVO" || isArchivedUser(person)) return false;
    const assignment = assignments.find((item) => assignmentMatchesUser(item, person));
    return !(assignment?.marketIds?.length || person.marketId);
  });
  const alerts: Array<{ key: string; tone: "warn" | "info"; text: ReactNode; action: string; tab: string }> = [];
  if (canEdit && pendingTradeApprovals > 0)
    alerts.push({
      key: "trade",
      tone: "warn",
      text: <><strong>{pendingTradeApprovals} aprobación{pendingTradeApprovals === 1 ? "" : "es"} Trade</strong> esperan revisión.</>,
      action: "Revisar",
      tab: "aprobaciones-trade",
    });
  if (withoutEntry > 0)
    alerts.push({
      key: "entrada",
      tone: "warn",
      text: <><strong>{withoutEntry} promotor{withoutEntry === 1 ? "" : "es"}</strong> aún no marca{withoutEntry === 1 ? "" : "n"} entrada hoy.</>,
      action: "Ver marcaciones",
      tab: "marcaciones",
    });
  if (marketsWithoutWarehouse.length > 0)
    alerts.push({
      key: "almacen",
      tone: "info",
      text: <><strong>{marketsWithoutWarehouse.length} mercado{marketsWithoutWarehouse.length === 1 ? "" : "s"}</strong> sin almacén asignado: sus ventas no pueden descontar canjes.</>,
      action: "Ver mercados",
      tab: "mercados",
    });
  if (coordinatorsWithoutMarkets.length > 0)
    alerts.push({
      key: "coordinador",
      tone: "info",
      text: <><strong>{coordinatorsWithoutMarkets.map((person) => person.name).join(", ")}</strong> (coordinador) no tiene mercados asignados: hoy no ve datos.</>,
      action: "Asignar",
      tab: "asignaciones",
    });
  return (
    <section className="role-today" data-testid="analyst-today" aria-label="Resumen de hoy">
      <div className="role-kpis">
        <div>
          <span>Ventas de hoy</span>
          <strong>{formatSoles(amount)}</strong>
          <small>{todaySales.length} venta{todaySales.length === 1 ? "" : "s"}</small>
        </div>
        <div>
          <span>Planchas</span>
          <strong>{planchas}</strong>
          <small>+ {looseUnits} unidades sueltas</small>
        </div>
        <div>
          <span>Ventas con canje</span>
          <strong>{withCanje}</strong>
          <small>{noCanjeToday ? `${noCanjeToday} sin canje (Juliaca o Puno)` : `de ${todaySales.length} hoy`}</small>
        </div>
        <div>
          <span>En jornada ahora</span>
          <strong>
            {working} de {activePromoters.length}
          </strong>
          <small className={withoutEntry ? "warn" : ""}>
            {withoutEntry ? `${withoutEntry} sin marcar entrada` : "Todos marcaron"}
          </small>
        </div>
      </div>
      <div className="role-grid">
        <div className="role-card">
          <h2>Requiere atención</h2>
          {alerts.length ? (
            alerts.map((alert) => (
              <div className={`role-alert ${alert.tone}`} key={alert.key}>
                {alert.tone === "warn" ? <AlertTriangle /> : <MapPin />}
                <span>{alert.text}</span>
                <Btn variant="outline" onClick={() => onTab(alert.tab)} testId={`button-attention-${alert.key}`}>
                  {alert.action}
                </Btn>
              </div>
            ))
          ) : (
            <p className="role-alert info">
              <CheckCircle2 /> <span>Todo en orden por ahora.</span>
            </p>
          )}
        </div>
        {canEdit && (
          <div className="role-card">
            <h2>Acciones rápidas</h2>
            <div className="quick-actions">
              <button type="button" onClick={() => onCreate("market")} data-testid="quick-new-market"><MapPin /> Nuevo mercado</button>
              <button type="button" onClick={() => onCreate("client")} data-testid="quick-new-client"><Store /> Nuevo cliente</button>
              <button type="button" onClick={() => onCreate("user")} data-testid="quick-new-user"><UserRound /> Nuevo usuario</button>
              <button type="button" onClick={() => onCreate("sale")} data-testid="quick-new-sale"><ShoppingBag /> Venta de promotor</button>
              <button type="button" onClick={() => onTab("traslados")}><Truck /> Traslado de stock</button>
              <button type="button" onClick={() => onTab("dinamicas")}><Gift /> Dinámicas</button>
              <button type="button" onClick={() => onTab("tabla-canjes")}><Gift /> Tabla Canjes</button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

// Alerta "Sin marcación hoy": promotores activos que aún no marcaron Entrada (hora de Lima).
// Se consulta al abrir el panel y cada hora en punto de 7:00 a 19:00; en esas horas avisa con un mensaje
// (y una notificación del navegador si se activó).
type MissingAttendancePromoter = { id: string; dni: string; name: string; role: string; phone?: string; markets: string[] };
type MissingAttendanceReport = {
  day: string;
  time: string;
  generatedAt: string;
  totalActive: number;
  markedCount: number;
  missingCount: number;
  missing: MissingAttendancePromoter[];
};
const MISSING_ALERT_FIRST_HOUR = 7;
const MISSING_ALERT_LAST_HOUR = 19;
function limaHourNow() {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Lima", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
}
function MissingAttendanceAlert({ user, notify }: { user: AppUser; notify: (message: string, error?: boolean) => void }) {
  const [report, setReport] = useState<MissingAttendanceReport | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [browserAlerts, setBrowserAlerts] = useState(
    () => typeof Notification !== "undefined" && Notification.permission === "granted",
  );
  const load = async (announce: boolean) => {
    setLoading(true);
    try {
      const response = await fetch("/api/app-storage/attendance/missing", {
        headers: { "x-admin-dni": user.dni, "x-admin-key": sessionAdminKey(user) },
      });
      const payload = (await response.json().catch(() => ({}))) as MissingAttendanceReport & { message?: string };
      if (!response.ok) throw new Error(payload.message || "No se pudo consultar la asistencia.");
      setReport(payload);
      if (announce) {
        const text = payload.missingCount
          ? `Alerta ${payload.time}: ${payload.missingCount} de ${payload.totalActive} promotores activos aún no marcan asistencia.`
          : `Alerta ${payload.time}: todos los promotores activos ya marcaron asistencia.`;
        notify(text, payload.missingCount > 0);
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          try {
            new Notification("Sin marcación de asistencia", { body: text });
          } catch {
            /* algunos navegadores no permiten Notification fuera de un service worker */
          }
        }
      }
    } catch (error) {
      if (announce) notify(error instanceof Error ? error.message : "No se pudo consultar la asistencia.", true);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(false);
    let timer: number | undefined;
    const schedule = () => {
      const now = new Date();
      const next = new Date(now);
      next.setMinutes(0, 5, 0);
      next.setHours(now.getHours() + 1);
      timer = window.setTimeout(() => {
        const hour = limaHourNow();
        void load(hour >= MISSING_ALERT_FIRST_HOUR && hour <= MISSING_ALERT_LAST_HOUR);
        schedule();
      }, next.getTime() - now.getTime());
    };
    schedule();
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);
  const enableBrowserAlerts = async () => {
    if (typeof Notification === "undefined") {
      notify("Este navegador no permite notificaciones.", true);
      return;
    }
    const permission = await Notification.requestPermission();
    setBrowserAlerts(permission === "granted");
    notify(permission === "granted" ? "Avisos del navegador activados (cada hora de 7:00 a 19:00)." : "No se activaron los avisos del navegador.", permission !== "granted");
  };
  const filtered = (report?.missing || []).filter((item) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [item.name, item.dni, item.role, ...item.markets].join(" ").toLowerCase().includes(q);
  });
  const exportCsv = () => {
    if (!report) return;
    const rows = [
      ["Fecha", "Hora de consulta", "Promotor", "DNI", "Rol", "Teléfono", "Mercados asignados"],
      ...report.missing.map((item) => [report.day, report.time, item.name, item.dni, item.role, item.phone || "", item.markets.join(" / ")]),
    ];
    const csv = rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `sin-marcacion-${report.day}-${report.time.replace(":", "")}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  if (!report) return null;
  return (
    <>
      <div className={`missing-attendance ${report.missingCount ? "has-missing" : "all-marked"}`} data-testid="missing-attendance-alert">
        <div>
          <strong>
            {report.missingCount
              ? `${report.missingCount} de ${report.totalActive} promotores activos sin marcar asistencia hoy`
              : `Todos los promotores activos (${report.totalActive}) marcaron asistencia hoy`}
          </strong>
          <small>
            Marcaron: {report.markedCount} · Actualizado {report.time} · Alerta cada hora de 7:00 a 19:00
          </small>
        </div>
        <div className="missing-attendance-actions">
          {!browserAlerts && (
            <Btn variant="outline" onClick={() => void enableBrowserAlerts()} testId="button-enable-attendance-alerts">
              Activar avisos
            </Btn>
          )}
          {report.missingCount > 0 && (
            <Btn onClick={() => setOpen(true)} testId="button-missing-attendance">
              Ver quiénes
            </Btn>
          )}
        </div>
      </div>
      {open && (
        <Modal
          title="Sin marcación de asistencia hoy"
          detail={`${report.missingCount} de ${report.totalActive} promotores activos · ${report.day} · actualizado ${report.time}`}
          close={() => setOpen(false)}
          className="modal-missing-attendance"
        >
          <div className="missing-attendance-tools">
            <input
              className="search-input"
              placeholder="Buscar promotor, DNI o mercado"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="input-missing-search"
            />
            <Btn variant="outline" onClick={() => void load(false)} disabled={loading}>
              {loading ? "Actualizando..." : "Actualizar"}
            </Btn>
            <Btn variant="outline" onClick={exportCsv} testId="button-missing-csv">
              Descargar CSV
            </Btn>
          </div>
          <div className="table-scroll">
            <table className="data-table" data-testid="missing-attendance-table">
              <thead>
                <tr>
                  <th>Promotor</th>
                  <th>DNI</th>
                  <th>Rol</th>
                  <th>Teléfono</th>
                  <th>Mercados asignados</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id}>
                    <td>{item.name}</td>
                    <td>{item.dni}</td>
                    <td>{item.role}</td>
                    <td>{item.phone || "—"}</td>
                    <td>{item.markets.length ? item.markets.join(", ") : "Sin asignación"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}
    </>
  );
}
function AnalystApp({
  user,
  productPrices,
  setProductPrices,
  categories,
  setCategories,
  markets,
  setMarkets,
  users,
  setUsers,
  clients,
  setClients,
  sales,
  setSales,
  attendance,
  setAttendance,
  inventory,
  movements,
  assignments,
  setAssignments,
  setInventory,
  setMovements,
  closures,
  setClosures,
  notify,
}: {
  user: AppUser;
  productPrices: ProductPrice[];
  setProductPrices: (value: ProductPrice[]) => void;
  categories: Category[];
  setCategories: (value: Category[]) => void;
  markets: Market[];
  setMarkets: (value: Market[]) => void;
  users: AppUser[];
  setUsers: (value: AppUser[]) => void;
  clients: Client[];
  setClients: (value: Client[]) => void;
  sales: Sale[];
  setSales: (value: Sale[]) => void;
  attendance: Attendance[];
  setAttendance: (value: Attendance[]) => void;
  inventory: MarketInventory[];
  movements: InventoryMovement[];
  assignments: PromoterAssignment[];
  setAssignments: (value: PromoterAssignment[]) => void;
  setInventory: (value: MarketInventory[]) => void;
  setMovements: (value: InventoryMovement[]) => void;
  closures: SessionClosure[];
  setClosures: (value: SessionClosure[]) => void;
  notify: (message: string, error?: boolean) => void;
}) {
  const [tab, setTab] = useState("inicio");
  const [query, setQuery] = useState("");
  const [salesQuery, setSalesQuery] = useState("");
  const [modal, setModal] = useState<
    "user" | "client" | "market" | "canje" | "product" | "category" | null
  >(null);
  const [editingSale, setEditingSale] = useState<Sale | null>(null);
  const [editingDegustacion, setEditingDegustacion] =
    useState<InventoryMovement | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [newAdminSale, setNewAdminSale] = useState(false);
  const [adminPromoterId, setAdminPromoterId] = useState("");
  const [adminMarketId, setAdminMarketId] = useState("");
  const [adminClientId, setAdminClientId] = useState("");
  const [adminSaleDate, setAdminSaleDate] = useState(() =>
    new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString().slice(0, 16),
  );
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [editingProduct, setEditingProduct] = useState<ProductPrice | null>(
    null,
  );
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [productSearch, setProductSearch] = useState("");
  const [categorySearch, setCategorySearch] = useState("");
  const [recordEdit, setRecordEdit] = useState<EditableRecord | null>(null);
  const [marketSearch, setMarketSearch] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [attendanceSearch, setAttendanceSearch] = useState("");
  const [salesCascade, setSalesCascade] = useState<CascadeFilter>(emptyCascade);
  const [attendanceCascade, setAttendanceCascade] = useState<CascadeFilter>(emptyCascade);
  const [tradeApprovals, setTradeApprovals] = useState<TradeApproval[]>([]);
  const [tradeApprovalsLoading, setTradeApprovalsLoading] = useState(false);
  const tradeApprovalsRequestInFlight = useRef(false);
  const [marketWarehouses, setMarketWarehouses] = useState<Warehouse[]>([]);
  const loadMarketWarehouses = () =>
    fetch("/api/app-storage/warehouses")
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.message || "No se pudieron cargar los almacenes.");
        setMarketWarehouses(Array.isArray(payload.warehouses) ? payload.warehouses : []);
      })
      .catch(() => setMarketWarehouses([]));
  useEffect(() => {
    void loadMarketWarehouses();
  }, []);
  const marketWarehouseMap = Object.fromEntries(marketWarehouses.map((warehouse) => [warehouse.id, warehouse.name]));
  const loadTradeApprovals = async () => {
    if (tradeApprovalsRequestInFlight.current) return;
    tradeApprovalsRequestInFlight.current = true;
    setTradeApprovalsLoading(true);
    try {
      const response = await fetch("/api/app-storage/trade-approvals");
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "No se pudieron cargar las aprobaciones.");
      setTradeApprovals(Array.isArray(payload.approvals) ? payload.approvals : []);
    } catch (error) {
      notify(error instanceof Error ? error.message : "No se pudieron cargar las aprobaciones Trade.", true);
    } finally {
      tradeApprovalsRequestInFlight.current = false;
      setTradeApprovalsLoading(false);
    }
  };
  useEffect(() => {
    void loadTradeApprovals();
    const timer = window.setInterval(() => void loadTradeApprovals(), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const resolveTradeApproval = async (approval: TradeApproval, decision: "APROBADA" | "RECHAZADA") => {
    try {
      const response = await fetch(`/api/app-storage/trade-approvals/${approval.id}/resolve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-dni": user.dni,
          "x-admin-key": sessionAdminKey(user),
        },
        body: JSON.stringify({ decision }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "No se pudo resolver la solicitud.");
      if (payload.snapshot) {
        setSales(payload.snapshot.sales || sales);
        setMovements(payload.snapshot.movements || movements);
      }
      await loadTradeApprovals();
      notify(decision === "APROBADA" ? "Solicitud aprobada. La venta ya está visible en Ventas y reportes." : "Solicitud Trade rechazada.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "No se pudo resolver la solicitud.", true);
    }
  };
  const adminPromoter = users.find((person) => person.id === adminPromoterId);
  const adminAssignment = adminPromoter
    ? assignments.find((item) => assignmentMatchesUser(item, adminPromoter))
    : undefined;
  const adminMarketIds =
    adminAssignment?.marketIds ||
    (adminPromoter?.marketId ? [adminPromoter.marketId] : []);
  const adminMarkets = markets.filter(
    (item) => item.status === "ACTIVO" && adminMarketIds.includes(item.id),
  );
  const adminClients = clients.filter(
    (item) =>
      item.status === "ACTIVO" &&
      item.marketId === adminMarketId &&
      adminMarketIds.includes(item.marketId) &&
      (adminAssignment ? adminAssignment.clientIds.includes(item.id) : true),
  );
  const activeMarkets = markets.filter((market) => market.status === "ACTIVO");
  const canManageCatalogs = user.role === "ANALISTA" || user.role === "ADMIN";
  const visibleUsers = users.filter((current) => !isArchivedUser(current));
  const marketMap = useMemo(() => Object.fromEntries(markets.map((market) => [market.id, market])), [markets]);
  const marketAssignmentSummary = useMemo(
    () =>
      Object.fromEntries(
        markets.map((market) => [
          market.id,
          {
            clients: clients.filter(
              (client) =>
                client.marketId === market.id && client.status === "ACTIVO",
            ).length,
            promoters: users.filter((current) => {
              if (
                isArchivedUser(current) ||
                !isPromoterRole(current.role) ||
                current.status !== "ACTIVO"
              )
                return false;
              const assignment = assignments.find((item) =>
                assignmentMatchesUser(item, current),
              );
              return assignment
                ? assignment.marketIds.includes(market.id)
                : current.marketId === market.id;
            }).length,
          },
        ]),
      ),
    [markets, clients, users, assignments],
  );
  const today = attendanceDay();
  const orderedAttendance = useMemo(
    () => sortNewestByDate(attendance),
    [attendance],
  );
  const automaticClosures = useMemo(
    () =>
      sortNewestByDate(
        closures.filter(
          (closure) =>
            closure.automatic || closure.closureType === "AUTOMATICO",
        ),
      ),
    [closures],
  );
  const marketOptions = activeMarkets.map((market) => ({
    value: market.id,
    label: `${market.name} · ${market.region || market.department} · ${market.district}`,
  }));
  if (user.role === "COORDINADOR")
    return (
      <CoordinatorApp
        user={user}
        markets={markets}
        users={users}
        clients={clients}
        sales={sales}
        movements={movements}
        assignments={assignments}
        productPrices={productPrices}
        attendance={attendance}
        closures={closures}
        notify={notify}
      />
    );
  const exportSales = () => {
    downloadCsv(
      `ventas-${today}.csv`,
      [
        "Código venta",
        "Fecha",
        "Promotor",
        "Rol promotor",
        "Cliente",
        "Nombre cliente final",
        "Mercado",
        "Región",
        "Departamento",
        "Provincia",
        "Distrito",
        "Tipo",
        "Marca / producto",
        "Unidades por marca",
        "Monto unitario por marca (S/)",
        "Unidades totales",
        "Peso (kg)",
        "Ingreso total (S/)",
        "Escala de canje",
        "Código escala",
        "Tipo de canje",
        "Bonificación",
        "Número de canjes",
        "Comentario",
        "Stock degustación del promotor",
        "Stock AVENA del promotor",
        "Stock SPAGHETTI del promotor",
        "Stock BATEA del promotor",
        "Stock MANDIL del promotor",
        "Estado",
        "Link foto boleta",
        "Link foto canje",
      ],
      // Descarga lo que se ve: con filtros activos, solo las ventas filtradas.
      filteredAdminSales.map((sale) => {
        const breakdown = saleExportBreakdown(sale, productPrices);
        const promoter = users.find((user) => user.id === sale.promoterId);
        const stock = userRedemptionStock(
          promoter || {
            id: "",
            dni: "",
            name: "",
            role: "PROMOTOR",
            status: "ACTIVO",
          },
        );
        const location = saleMarketLocation(sale, markets);
        return [
          sale.id,
          formatDate(sale.date),
          promoter?.name || "PROMOTOR NO IDENTIFICADO",
          sale.promoterRoleLabel ||
            promoter?.roleLabel ||
            sale.promoterRole ||
            promoter?.role ||
            "ROL NO IDENTIFICADO",
          clients.find((client) => client.id === sale.clientId)?.name,
          sale.finalClientName || "",
          marketMap[sale.marketId]?.name,
          location.region,
          location.department,
          location.province,
          location.district,
          sale.mode,
          breakdown.map((item) => item.label).join(" | "),
          breakdown.map((item) => item.units).join(" | "),
          breakdown.map((item) => item.unitPrice.toFixed(2)).join(" | "),
          sale.units,
          (sale.weightKg ?? 0).toFixed(3),
          (sale.amountSoles ?? 0).toFixed(2),
          sale.redemptionRuleName || "",
          sale.redemptionRuleCode || "",
          normalizeCanjeProgram(sale.canjeProgram),
          effectiveSaleBonus(sale) || "Sin canje",
          effectiveSaleRedemptionCount(sale),
          sale.comment || "",
          userTastingStock(
            promoter || {
              id: "",
              dni: "",
              name: "",
              role: "PROMOTOR",
              status: "ACTIVO",
            },
          ),
          stock.AVENA,
          stock.SPAGHETTI,
          stock.BATEA,
          stock.MANDIL,
          sale.status,
          photoExportLink(sale.receiptPhoto),
          photoExportLink(sale.exchangePhoto),
        ];
      }),
    );
    notify(
      "Reporte de ventas con ubicación, stock y links de fotos descargado",
    );
  };
  const exportClients = () => {
    downloadCsv(
      `clientes-${today}.csv`,
      [
        "Código",
        "Cliente",
        "Celular",
        "Categoría",
        "Mercado",
        "Distrito",
        "Estado",
      ],
      clients.map((client) => [
        client.code,
        client.name,
        client.phone || "",
        client.category || "",
        marketMap[client.marketId]?.name,
        marketMap[client.marketId]?.district,
        client.status,
      ]),
    );
    notify("Reporte de clientes descargado");
  };
  const exportUsers = () => {
    downloadCsv(
      `usuarios-${today}.csv`,
      [
        "ID",
        "DNI",
        "Nombre",
        "Rol",
        "Mercado",
        "Stock degustación",
        "Stock AVENA",
        "Stock SPAGHETTI",
        "Stock BATEA",
        "Stock MANDIL",
        "Estado",
      ],
      visibleUsers.map((user) => {
        const computed = isPromoterRole(user.role)
          ? calculatedPromoterStock(user.id, sales, movements)
          : {
              tastingStock: userTastingStock(user),
              redemptionStock: userRedemptionStock(user),
            };
        const stock = computed.redemptionStock;
        return [
          user.id,
          user.dni,
          user.name,
          user.roleLabel || user.role,
          marketMap[user.marketId || ""]?.name || "",
          computed.tastingStock,
          stock.AVENA,
          stock.SPAGHETTI,
          stock.BATEA,
          stock.MANDIL,
          user.status,
        ];
      }),
    );
    notify("Reporte de usuarios descargado");
  };
  const exportAttendance = () => {
    downloadCsv(
      `marcaciones-${today}.csv`,
      [
        "Código",
        "Tipo",
        "Fecha",
        "Promotor",
        "Rol promotor",
        "Tienda",
        "Departamento",
        "Foto",
        "Estado",
        "Link foto marcación",
      ],
      // Descarga lo que se ve: con filtros o búsqueda activos, solo lo filtrado.
      searchedAttendance.map((item) => {
        const promoter = users.find((user) => user.id === item.promoterId);
        const market = marketMap[item.marketId];
        return [
          item.id,
          item.type,
          formatDate(item.date),
          promoter?.name || "PROMOTOR NO IDENTIFICADO",
          item.promoterRoleLabel ||
            promoter?.roleLabel ||
            item.promoterRole ||
            promoter?.role ||
            "ROL NO IDENTIFICADO",
          clients.find((client) => client.id === item.clientId)?.name,
          market?.department || "DEPARTAMENTO NO IDENTIFICADO",
          item.photo,
          item.status,
          photoExportLink(item.photo),
        ];
      }),
    );
    notify("Marcaciones con links de fotos descargadas");
  };
  const exportBrands = () => {
    const rows = normalizedProducts(productPrices).map((product) => [
      product.sku,
      product.presentation || "BOLSA",
      product.product,
      product.brand || "",
      product.unitMeasure || 1,
      Math.round((product.weightKg || 0) * 1000),
      product.saleModes?.includes("PLANCHAS") ? product.unitsPerPlancha || 6 : "",
      product.saleModes?.length === 2
        ? "AMBOS"
        : product.saleModes?.[0] || "UNIDADES",
      Number(product.unitPrice || 0).toFixed(2),
      product.status || "ACTIVO",
    ]);
    downloadCsv(
      `marcas-productos-${today}.csv`,
      [
        "SKU",
        "PRESENTACION",
        "PRODUCTO",
        "MARCA",
        "MEDIDA UNITARIA",
        "GRAMAJE",
        "UNIDADES POR PLANCHA",
        "MODALIDAD",
        "PRECIO UNITARIO (S/)",
        "ESTADO",
      ],
      rows,
    );
    notify("Catálogo de Marcas y productos descargado.");
  };

  const importBrandsFile = async (file: File) => {
    try {
      const records = await parseImportRecords(file);
      const currentCatalog = normalizedProducts(productPrices);
      const grouped = new Map<
        string,
        {
          sku: string;
          product: string;
          brand: string;
          presentation: "CAJA" | "BOLSA" | "LATA";
          unitMeasure: number;
          weightKg: number;
          unitsPerPlancha: number;
          unitPrice: number;
          saleModes: Set<SaleMode>;
          status: Status;
        }
      >();
      let skipped = 0;

      const baseProductName = (value: string) =>
        value
          .replace(/\s*-?\s*\(?\s*PLANCHA\s*\*\s*\d+\s*\)?\s*$/i, "")
          .replace(/\s+/g, " ")
          .trim();

      for (const record of records) {
        const rawProduct = csvField(record, [
          "producto",
          "nombreproducto",
          "descripcion",
        ]).trim();
        const brand = csvField(record, ["marca", "brand"]).trim().toUpperCase();
        if (!rawProduct || !brand) {
          skipped += 1;
          continue;
        }

        const productName = baseProductName(rawProduct).toUpperCase();
        const planchaMatch = rawProduct.match(/PLANCHA\s*\*\s*(\d+)/i);
        const presentationValue = normalizeCsvHeader(
          csvField(record, ["presentacion", "presentation"]),
        );
        const presentation: "CAJA" | "BOLSA" | "LATA" | null =
          presentationValue === "caja"
            ? "CAJA"
            : presentationValue === "bolsa"
              ? "BOLSA"
              : presentationValue === "lata"
                ? "LATA"
                : null;
        if (!presentation) {
          skipped += 1;
          continue;
        }

        const measure = Math.max(
          1,
          Math.floor(
            csvNumber(
              csvField(record, [
                "medidaunitaria",
                "medida",
                "unidad",
                "unidadesporempaque",
              ]),
            ) || 1,
          ),
        );
        const grams = csvNumber(
          csvField(record, ["gramaje", "gramos", "peso", "pesogr"]),
        );
        if (grams <= 0) {
          skipped += 1;
          continue;
        }

        const modalityRaw = normalizeCsvHeader(
          csvField(record, ["modalidad", "tipoventa", "ventamodalidad"]),
        );
        const inferredPlancha = Boolean(planchaMatch) || measure > 1;
        const rowModes: SaleMode[] =
          modalityRaw === "planchas" || modalityRaw === "plancha"
            ? ["PLANCHAS"]
            : modalityRaw === "unidades" || modalityRaw === "unidad"
              ? ["UNIDADES"]
              : modalityRaw === "ambos"
                ? ["UNIDADES", "PLANCHAS"]
                : inferredPlancha
                  ? ["PLANCHAS"]
                  : ["UNIDADES"];

        const explicitUnitsPerPlancha = Math.floor(
          csvNumber(
            csvField(record, [
              "unidadesporplancha",
              "undxplancha",
              "undplancha",
              "unidadesplancha",
            ]),
          ),
        );
        const rowUnitsPerPlancha = Math.max(
          1,
          explicitUnitsPerPlancha ||
            Number(planchaMatch?.[1] || 0) ||
            (rowModes.includes("PLANCHAS") ? measure : 1),
        );

        // En el archivo de Marcas, GRAMAJE siempre representa el peso
        // de una unidad del producto, incluso en las filas de PLANCHA.
        const unitGrams = grams;

        const key = [
          normalizeCsvHeader(brand),
          normalizeCsvHeader(productName),
          presentation,
        ].join("|");
        const existingCatalog = currentCatalog.find(
          (item) =>
            normalizeCsvHeader(item.product) === normalizeCsvHeader(productName) &&
            normalizeCsvHeader(item.brand || "") === normalizeCsvHeader(brand) &&
            item.presentation === presentation,
        );
        const existingGroup = grouped.get(key);
        const explicitSku = csvField(record, [
          "sku",
          "codigo",
          "codigoproducto",
        ]).trim();
        const generatedSku =
          explicitSku ||
          existingCatalog?.sku ||
          `MAR-${normalizeCsvHeader(brand).toUpperCase()}-${normalizeCsvHeader(productName)
            .toUpperCase()
            .slice(0, 24)}-${presentation}`;

        const rowPrice = Math.max(
          0,
          csvNumber(
            csvField(record, [
              "preciounitario",
              "precio",
              "preciounitarios",
            ]),
          ),
        );
        const rowStatus = csvStatus(csvField(record, ["estado", "status"]));

        if (!existingGroup) {
          grouped.set(key, {
            sku: generatedSku,
            product: productName,
            brand,
            presentation,
            unitMeasure: rowModes.includes("UNIDADES") ? measure : 1,
            weightKg: unitGrams / 1000,
            unitsPerPlancha: rowUnitsPerPlancha,
            unitPrice: rowPrice || Number(existingCatalog?.unitPrice || 0),
            saleModes: new Set(rowModes),
            status: rowStatus,
          });
          continue;
        }

        rowModes.forEach((mode) => existingGroup.saleModes.add(mode));
        if (rowModes.includes("UNIDADES")) {
          existingGroup.unitMeasure = measure;
          existingGroup.weightKg = unitGrams / 1000;
        }
        if (rowModes.includes("PLANCHAS"))
          existingGroup.unitsPerPlancha = rowUnitsPerPlancha;
        if (!existingGroup.unitPrice && rowPrice) existingGroup.unitPrice = rowPrice;
        if (explicitSku) existingGroup.sku = explicitSku;
        existingGroup.status = rowStatus;
        grouped.set(key, existingGroup);
      }

      if (!grouped.size)
        throw new Error(
          "No se encontraron productos válidos. Revisa PRODUCTO, MARCA y GRAMAJE.",
        );

      let imported = 0;
      for (const item of grouped.values()) {
        const saleModes = Array.from(item.saleModes);
        const catalogRecord: ProductPrice = {
          sku: item.sku.toUpperCase(),
          product: item.product,
          brand: item.brand,
          presentation: item.presentation,
          unitMeasure: item.unitMeasure,
          weightKg: item.weightKg,
          unitsPerPlancha: item.unitsPerPlancha,
          unitsPerPackage: item.unitMeasure,
          unitPrice: item.unitPrice,
          totalPrice: item.unitPrice * item.unitMeasure,
          saleModes,
          status: item.status,
          updatedAt: new Date().toISOString(),
        };
        await adminRequest("/catalog/products", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ record: catalogRecord }),
        });
        imported += 1;
      }

      notify(
        `${imported} producto(s) actualizado(s) en Marcas${skipped ? ` · ${skipped} fila(s) omitida(s)` : ""}.`,
      );
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo importar el catálogo de Marcas.",
        true,
      );
    }
  };

  const exportMarkets = async () => {
    try {
      const response = await fetch("/api/app-storage/warehouses");
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "No se pudieron cargar los almacenes.");
      const warehouses = Array.isArray(payload.warehouses) ? payload.warehouses as Warehouse[] : [];
      const warehouseMap = Object.fromEntries(warehouses.map((warehouse) => [warehouse.id, warehouse.name]));
      downloadCsv(
        `mercados-${today}.csv`,
        ["Código","Mercado","Región","Departamento","Provincia","Distrito","Almacén","Estado"],
        markets.map((market) => [
          market.id,
          market.name,
          market.region,
          market.department,
          market.province,
          market.district,
          market.warehouseId ? warehouseMap[market.warehouseId] || market.warehouseId : "",
          market.status,
        ]),
      );
      notify("Información de mercados descargada con almacén.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "No se pudo descargar mercados.", true);
    }
  };
  const importMarketsFile = async (file: File) => {
    try {
      const records = await parseImportRecords(file);
      const warehouseResponse = await fetch("/api/app-storage/warehouses");
      const warehousePayload = await warehouseResponse.json();
      if (!warehouseResponse.ok) throw new Error(warehousePayload.message || "No se pudieron cargar los almacenes.");
      const warehouses = Array.isArray(warehousePayload.warehouses) ? warehousePayload.warehouses as Warehouse[] : [];
      let count = 0;
      for (const record of records) {
        const name = csvField(record, ["nombredelmercado","nombremercado","mercado","nombre"]);
        if (!name) continue;
        const warehouseValue = csvField(record, ["almacen","nombrealmacen","nombredealmacen","warehouse","warehouseid"]);
        const normalizedWarehouse = normalizeCsvHeader(warehouseValue);
        const warehouse = warehouses.find((item) =>
          item.id === warehouseValue ||
          normalizeCsvHeader(item.name) === normalizedWarehouse
        );
        if (!warehouse) throw new Error(`El almacén "${warehouseValue || "vacío"}" de ${name} no existe.`);
        const department = csvField(record, ["departamento"]).toUpperCase();
        const province = csvField(record, ["provincia","ciudad"]).toUpperCase();
        const district = csvField(record, ["distrito"]).toUpperCase();
        if (!department || !province || !district) throw new Error(`Completa Departamento, Provincia y Distrito para ${name}.`);
        const market: Market = {
          id: csvField(record, ["codigo","idmerc","idmercado","id"]) || `MKT-IMP-${Date.now()}-${count + 1}`,
          name: name.toUpperCase(),
          region: (csvField(record, ["region"]) || department).toUpperCase(),
          department,
          province,
          district,
          warehouseId: warehouse.id,
          status: csvStatus(csvField(record, ["estado","status"])),
        };
        await adminRequest("/markets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ market }),
        }, { refreshCatalog: false });
        count += 1;
      }
      if (!count) throw new Error("No se encontraron mercados válidos en el archivo.");
      notify(`${count} mercado(s) importado(s) y guardado(s) en DigitalOcean.`);
      window.location.reload();
    } catch (error) {
      notify(error instanceof Error ? error.message : "No se pudo importar mercados.", true);
    }
  };
  const exportSummary = () => {
    const summaryRows = aggregateSalesByRegionCity(sales, markets);
    downloadCsv(
      `resumen-${today}.csv`,
      [
        "Región",
        "Ciudad",
        "Ventas (S/)",
        "Ventas (unidades)",
        "Venta (kg)",
        "Pedidos",
      ],
      summaryRows.map((row) => [
        row.region,
        row.city,
        row.soles.toFixed(2),
        row.units,
        row.kilos.toFixed(3),
        row.salesCount,
      ]),
    );
    notify("Resumen por región y ciudad descargado");
  };
  const persistImportedSnapshot = async (snapshot: Partial<CloudSnapshot>) => {
    let revision =
      safeStorageGet(CATALOG_REVISION_STORE_KEY) || undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await fetch(APP_STORAGE_SYNC, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot, catalogRevision: revision }),
      });
      const payload = (await response.json()) as {
        message?: string;
        catalogRevision?: string | null;
      };
      if (!response.ok)
        throw new Error(
          payload.message || "No se pudo guardar la actualización",
        );
      if (payload.catalogRevision) {
        safeStorageSet(
          CATALOG_REVISION_STORE_KEY,
          payload.catalogRevision,
        );
        if (payload.catalogRevision !== revision && attempt === 0) {
          revision = payload.catalogRevision;
          continue;
        }
      }
      return;
    }
  };
  const mergeImportedUsers = async (
    records: Record<string, string>[],
    authoritative = false,
  ) => {
    const imported: AppUser[] = [];
    let skipped = 0;
    const importId = Date.now();
    records.forEach((record, index) => {
      const importedUser = importedUserFromRecord(record, index, markets);
      if (!importedUser) {
        skipped += 1;
        return;
      }
      imported.push({
        ...importedUser,
        id:
          csvField(record, ["id", "codigo", "idusuario", "idpromotor"]) ||
          `USR-IMP-${importId}-${index + 1}`,
      });
    });
    if (!imported.length)
      throw new Error(
        "No se encontraron filas válidas. Revisa DNI, nombre, rol y mercado para promotores.",
      );
    if (authoritative && skipped)
      throw new Error(
        `El archivo tiene ${skipped} fila${skipped === 1 ? "" : "s"} inválida${skipped === 1 ? "" : "s"}. No se retiró ningún usuario.`,
      );
    const repeatedDnis = imported
      .filter(
        (item, index) =>
          imported.findIndex((candidate) => candidate.dni === item.dni) !==
          index,
      )
      .map((item) => item.dni);
    if (repeatedDnis.length)
      throw new Error(
        "El archivo contiene DNI repetidos. No se actualizó ningún usuario.",
      );
    const next = [...users];
    imported.forEach((item) => {
      const index = next.findIndex((current) => current.dni === item.dni);
      if (index >= 0) {
        const current = next[index];
        next[index] = {
          ...current,
          ...item,
          id: current.id,
          ...(item.redemptionStock
            ? {
                redemptionStock: {
                  ...userRedemptionStock(current),
                  ...item.redemptionStock,
                },
              }
            : {}),
        };
      } else next.push(item);
    });
    setUsers(next);
    writeStore("bt-users", next);
    await persistImportedSnapshot({ users: next });
    return `${imported.length} usuarios importados${skipped ? ` · ${skipped} filas omitidas` : ""}`;
  };
  const importUsers = async (file: File) => {
    setSyncing(true);
    try {
      notify(await mergeImportedUsers(parseCsvRecords(await file.text())));
    } catch (error) {
      notify(
        `No se pudo importar usuarios: ${error instanceof Error ? error.message : "formato inválido"}`,
        true,
      );
    } finally {
      setSyncing(false);
    }
  };
  const mergeImportedClients = async (records: Record<string, string>[]) => {
    const imported: Client[] = [];
    let skipped = 0;
    records.forEach((record) => {
      const name = csvField(record, [
        "cliente",
        "nombre",
        "nombrecliente",
        "tienda",
        "razonsocial",
        "nombrecomercial",
      ]);
      const marketId = csvMarketId(
        csvField(record, [
          "marketid",
          "idmercado",
          "idmerc",
          "mercado",
          "market",
          "nombremercado",
        ]),
        markets,
      );
      if (!name || !marketId) {
        skipped += 1;
        return;
      }
      const code =
        csvField(record, ["codigo", "code", "codigocliente"]);
      const rawCategory = csvField(record, ["categoria", "category"])
        .trim()
        .toUpperCase();
      const category =
        categories.find(
          (item) =>
            item.status === "ACTIVO" &&
            (item.id === rawCategory || item.name === rawCategory),
        )?.id || categories.find((item) => item.status === "ACTIVO")?.id;
      if (!category) {
        skipped += 1;
        return;
      }
      imported.push({
        id: csvField(record, ["id", "idcliente"]) || (code ? clients.find(c => c.code.toUpperCase() === code.toUpperCase())?.id : undefined) || crypto.randomUUID(),
        code,
        name,
        phone:
          csvField(record, ["celular", "telefono", "phone", "movil"]) ||
          undefined,
        category,
        marketId,
        status: csvStatus(csvField(record, ["estado", "status"])),
      });
    });
    if (!imported.length)
      throw new Error(
        "No se encontraron filas válidas. Revisa cliente y mercado.",
      );
    let saved = 0;
    const next = [...clients];
    for (const item of imported) {
      const existing = next.find(c => c.id === item.id);
      if (existing && (existing.name.trim().toUpperCase() !== item.name.trim().toUpperCase() || existing.marketId !== item.marketId)) {
        skipped += 1;
        continue;
      }
      try {
        const payload = await adminRequest("/clients", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({client:item})});
        const confirmed = payload.client;
        if (!confirmed) throw new Error("Cliente no confirmado");
        const pos = next.findIndex(c => c.id === confirmed.id);
        if (pos >= 0) next[pos] = confirmed;
        else next.push(confirmed);
        saved++;
      } catch { skipped++; }
    }
    setClients(next);
    writeStore("bt-clients", next);
    return `${saved} clientes confirmados · ${skipped} filas omitidas o rechazadas`;
  };
  const importClients = async (file: File) => {
    setSyncing(true);
    try {
      notify(await mergeImportedClients(parseCsvRecords(await file.text())));
    } catch (error) {
      notify(
        `No se pudo importar clientes: ${error instanceof Error ? error.message : "formato inválido"}`,
        true,
      );
    } finally {
      setSyncing(false);
    }
  };
  const downloadUsersExample = () => {
    const market = activeMarkets[0] || markets[0];
    downloadCsv(
      "ejemplo-usuarios.csv",
      ["DNI", "Nombre", "Rol", "Mercado", "Estado"],
      [
        [
          "87654322",
          "Promotor Ejemplo",
          "PROMOTOR",
          market?.name || "MERCADO MODELO",
          "ACTIVO",
        ],
      ],
    );
    notify("Ejemplo de usuarios descargado");
  };
  const downloadClientsExample = () => {
    const market = activeMarkets[0] || markets[0];
    downloadCsv(
      "ejemplo-clientes.csv",
      ["Código", "Cliente", "Celular", "Categoría", "Mercado", "Estado"],
      [
        [
          "CLI-EJEMPLO-001",
          "Bodega Ejemplo",
          "999888777",
          "MIXTO",
          market?.name || "MERCADO MODELO",
          "ACTIVO",
        ],
      ],
    );
    notify("Ejemplo de clientes descargado");
  };
  const applyAdminSnapshot = (
    snapshot: Partial<CloudSnapshot> | undefined,
    removedSaleId?: string,
  ) => {
    if (!snapshot) return;
    if (Array.isArray(snapshot.markets)) {
      setMarkets(snapshot.markets);
      writeStore("bt-markets", snapshot.markets);
    }
    if (Array.isArray(snapshot.users)) {
      const localUsers = users;
      const nextUsers = snapshot.users.map((cloudUser) => {
        const localUser = localUsers.find(
          (item) => item.id === cloudUser.id || item.dni === cloudUser.dni,
        );
        return { ...cloudUser, password: localUser?.password };
      });
      setUsers(nextUsers);
      writeStore("bt-users", nextUsers);
    }
    if (Array.isArray(snapshot.clients)) {
      setClients(snapshot.clients);
      writeStore("bt-clients", snapshot.clients);
    }
    if (Array.isArray(snapshot.sales)) {
      const nextSales = mergeSales(sales, snapshot.sales).filter(
        (sale) => sale.id !== removedSaleId,
      );
      setSales(nextSales);
      writeStore("bt-sales", nextSales);
    }
    if (Array.isArray(snapshot.attendance)) {
      setAttendance(snapshot.attendance);
      writeStore("bt-attendance", snapshot.attendance);
    }
    if (Array.isArray(snapshot.inventory)) {
      const nextInventory = reconcileInventory(
        snapshot.inventory,
        Array.isArray(snapshot.movements) ? snapshot.movements : movements,
      );
      setInventory(nextInventory);
      writeStore("bt-inventory", nextInventory);
    }
    if (Array.isArray(snapshot.movements)) {
      setMovements(snapshot.movements);
      writeStore("bt-inventory-movements", snapshot.movements);
    }
    if (Array.isArray(snapshot.assignments)) {
      setAssignments(snapshot.assignments);
      writeStore("bt-promoter-assignments", snapshot.assignments);
    }
    if (Array.isArray(snapshot.closures)) {
      setClosures(snapshot.closures);
      writeStore("bt-session-closures", snapshot.closures);
    }
    if (Array.isArray(snapshot.productPrices)) {
      setProductPrices(snapshot.productPrices);
      writeStore(PRODUCT_PRICES_STORE_KEY, snapshot.productPrices);
    }
    if (Array.isArray(snapshot.categories)) {
      setCategories(snapshot.categories);
      writeStore(CATEGORIES_STORE_KEY, snapshot.categories);
    }
  };
  const adminRequest = async (
    path: string,
    init?: RequestInit,
    options: { refreshCatalog?: boolean } = {},
  ) => {
    const headers = new Headers(init?.headers);
    headers.set("X-Admin-Dni", user.dni);
    headers.set("X-Admin-Key", sessionAdminKey(user));
    const catalogRevision = safeStorageGet(CATALOG_REVISION_STORE_KEY);
    if (catalogRevision) headers.set("X-Catalog-Revision", catalogRevision);
    const response = await fetch(`${APP_STORAGE_ADMIN}${path}`, {
      ...init,
      headers,
    });
    const payload = (await response.json()) as {
      message?: string;
      catalogRevision?: string | null;
      snapshot?: Partial<CloudSnapshot>;
      market?: Market;
      user?: AppUser;
      client?: Client;
    };
    if (!response.ok)
      throw new Error(payload.message || "No se pudo guardar el cambio");
    if (payload.catalogRevision)
      safeStorageSet(CATALOG_REVISION_STORE_KEY, payload.catalogRevision);
    const saleDeletePrefix = "/sales/";
    const removedSaleId =
      init?.method === "DELETE" && path.startsWith(saleDeletePrefix)
        ? decodeURIComponent(path.slice(saleDeletePrefix.length))
        : undefined;
    applyAdminSnapshot(payload.snapshot, removedSaleId);
    // Las altas de catálogos devuelven confirmación inmediata después del COMMIT.
    // La actualización del catálogo se consulta aparte, sin bloquear el cierre del modal.
    // El registro guardado ya se muestra al instante (ver save*); este refresco solo
    // trae cambios de otros usuarios. Se agrupa y no se hace en importaciones masivas.
    if (options.refreshCatalog !== false && !payload.snapshot && init?.method === "POST" &&
        ["/markets", "/clients", "/users", "/catalog/products", "/catalog/categories"].includes(path)) {
      window.clearTimeout(catalogRefreshTimer);
      catalogRefreshTimer = window.setTimeout(() => {
        void fetch(APP_STORAGE_READ, { cache: "no-store" })
          .then(async (refresh) => {
            if (!refresh.ok) return;
            const result = await refresh.json() as { snapshot?: Partial<CloudSnapshot> };
            if (result.snapshot) applyAdminSnapshot(result.snapshot);
          })
          .catch((error) => console.warn("Catálogo pendiente de actualizar:", error));
      }, 2_000);
    }
    return payload;
  };
  const editRecord = (
    collection: EditableRecord["collection"],
    record: object,
  ) => setRecordEdit({ collection, record: { ...record } });
  const toggleRecordStatus = async (collection: "markets" | "users", record: {id:string; status:string}) => {
    const status = record.status === "ACTIVO" ? "INACTIVO" : "ACTIVO";
    if (!window.confirm(status === "INACTIVO" ? "¿Inhabilitar sin eliminar historial?" : "¿Habilitar registro?")) return;
    try {
      await adminRequest(`/records/${collection}/${encodeURIComponent(record.id)}`, {method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({record:{id:record.id,status}})});
      notify("Estado actualizado");
    } catch(error) { notify(error instanceof Error ? error.message : "No se pudo actualizar",true); }
  };
  const deleteRecord = async (
    collection: EditableRecord["collection"],
    record: { id: string },
  ) => {
    if (
      !window.confirm(
        "¿Eliminar definitivamente este registro? Los movimientos de stock se revertirán cuando corresponda.",
      )
    )
      return;
    try {
      await adminRequest(
        `/records/${collection}/${encodeURIComponent(record.id)}`,
        { method: "DELETE" },
      );
      notify("Registro eliminado");
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo eliminar",
        true,
      );
    }
  };
  const saveRecord = async (
    record: Record<string, unknown>,
    photo: File | null,
  ) => {
    if (!recordEdit) return false;
    try {
      await adminRequest(
        `/records/${recordEdit.collection}/${encodeURIComponent(String(record.id))}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ record }),
        },
      );
      if (photo && recordEdit.collection === "attendance")
        await queuePhotoUpload(
          photo,
          "attendance",
          String(record.id),
          "photo",
          {
            clientName:
              clients.find((x) => x.id === record.clientId)?.name || "CLIENTE",
            marketName:
              markets.find((x) => x.id === record.marketId)?.name || "MERCADO",
            recordType: "MARCACIÓN EDITADA",
          },
        );
      notify("Registro actualizado");
      return true;
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo guardar",
        true,
      );
      return false;
    }
  };
  const saveUser = async (newUser: AppUser) => {
    try {
      const payload = await adminRequest("/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user: newUser }),
      });
      // Se muestra al instante, sin la clave.
      const { password: _password, ...publicNewUser } = newUser;
      const nextUsers = upsertById(users, { ...publicNewUser, ...(payload.user || {}) } as AppUser, (item) => item.dni);
      setUsers(nextUsers);
      writeStore("bt-users", nextUsers);
      notify("Usuario creado y guardado en DigitalOcean");
      return true;
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo crear el usuario",
        true,
      );
      return false;
    }
  };
  const saveMarket = async (market: Market) => {
    try {
      const payload = await adminRequest("/markets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ market }),
      });
      // Se muestra al instante en la lista (antes aparecía recién con la descarga completa).
      const nextMarkets = upsertById(markets, payload.market || market, (item) => item.id);
      setMarkets(nextMarkets);
      writeStore("bt-markets", nextMarkets);
      setModal(null);
      notify("Mercado creado como ACTIVO");
      return true;
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo crear el mercado",
        true,
      );
      return false;
    }
  };
  const deleteMarket = async (market: Market) => {
    if (
      !window.confirm(
        `¿Eliminar definitivamente ${market.name} y sus clientes asociados?`,
      )
    )
      return;
    try {
      await adminRequest(`/markets/${encodeURIComponent(market.id)}`, {
        method: "DELETE",
      });
      notify(`Mercado eliminado: ${market.name}`);
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo eliminar el mercado",
        true,
      );
    }
  };
  const saveClient = async (client: Client) => {
    try {
      const payload = await adminRequest("/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client }),
      });
      // Se muestra al instante en la lista.
      const nextClients = upsertById(clients, payload.client || client, (item) => item.id);
      setClients(nextClients);
      writeStore("bt-clients", nextClients);
      notify("Cliente creado como ACTIVO");
      return true;
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo crear el cliente",
        true,
      );
      return false;
    }
  };
  const saveClientEdit = async (client: Client) => {
    try {
      const payload = await adminRequest("/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client }),
      });
      // Se muestra al instante en la lista.
      const nextClients = upsertById(clients, payload.client || client, (item) => item.id);
      setClients(nextClients);
      writeStore("bt-clients", nextClients);
      notify(`Cliente actualizado: ${client.name}`);
      return true;
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo actualizar el cliente",
        true,
      );
      return false;
    }
  };
  const deleteClient = async (client: Client) => {
    if (
      !window.confirm(
        `¿Eliminar al cliente ${client.name}? Solo se eliminará si no tiene ventas, marcaciones, asignaciones ni usuarios vinculados. Si tiene historial, debes dejarlo INACTIVO.`,
      )
    )
      return;
    try {
      await adminRequest(`/clients/${encodeURIComponent(client.id)}`, {
        method: "DELETE",
      });
      notify(`Cliente eliminado: ${client.name}`);
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo eliminar el cliente",
        true,
      );
    }
  };
  const saveCatalogProduct = async (record: ProductPrice) => {
    try {
      await adminRequest("/catalog/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ record }),
      });
      const nextProducts = upsertById(productPrices, record, (item) => item.sku);
      setProductPrices(nextProducts);
      writeStore(PRODUCT_PRICES_STORE_KEY, nextProducts);
      notify(`Producto guardado: ${record.product}`);
      return true;
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo guardar el producto",
        true,
      );
      return false;
    }
  };
  const saveCatalogCategory = async (record: Category) => {
    try {
      await adminRequest("/catalog/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ record }),
      });
      const nextCategories = upsertById(categories, record, (item) => item.id);
      setCategories(nextCategories);
      writeStore(CATEGORIES_STORE_KEY, nextCategories);
      notify(`Categoría guardada: ${record.name}`);
      return true;
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo guardar la categoría",
        true,
      );
      return false;
    }
  };
  const deleteCatalogRecord = async (
    kind: "products" | "categories",
    id: string,
    label: string,
  ) => {
    if (
      !window.confirm(
        `¿Retirar ${label} del catálogo? Los registros históricos conservarán esta información.`,
      )
    )
      return;
    try {
      await adminRequest(`/catalog/${kind}/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      notify(`${label} retirado del catálogo`);
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo retirar el registro",
        true,
      );
    }
  };
  const saveSaleEdit = async (
    sale: Sale,
    photos: { receipt: File | null; exchange: File | null },
  ) => {
    try {
      await adminRequest(`/sales/${encodeURIComponent(sale.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sale }),
      });
      const client = clients.find((item) => item.id === sale.clientId);
      const market = markets.find((item) => item.id === sale.marketId);
      const context = {
        clientName: client?.name || client?.code || "CLIENTE NO IDENTIFICADO",
        marketName: market?.name || "MERCADO NO IDENTIFICADO",
        recordType: "VENTA EDITADA",
      };
      const queueEditedPhoto = (
        file: File,
        field: "receiptPhoto" | "exchangePhoto",
      ) =>
        void queuePhotoUpload(file, "sale", sale.id, field, context).catch(() =>
          notify(
            "La venta se actualizó, pero no se pudo guardar la foto en la cola del dispositivo.",
            true,
          ),
        );
      if (photos.receipt) queueEditedPhoto(photos.receipt, "receiptPhoto");
      if (sale.bonus && photos.exchange)
        queueEditedPhoto(photos.exchange, "exchangePhoto");
      notify(
        `Venta actualizada: ${sale.id}. Las fotos nuevas quedaron en cola de subida.`,
      );
      return true;
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo editar la venta",
        true,
      );
      return false;
    }
  };
  const deleteSale = async (sale: Sale) => {
    if (
      !window.confirm(
        `¿Eliminar definitivamente la venta ${sale.id}? Esta acción también devolverá al inventario los canjes asociados y no se puede deshacer.`,
      )
    )
      return;
    try {
      await adminRequest(`/sales/${encodeURIComponent(sale.id)}`, {
        method: "DELETE",
      });
      if (editingSale?.id === sale.id) setEditingSale(null);
      notify(`Venta eliminada: ${sale.id}`);
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo eliminar la venta",
        true,
      );
    }
  };
  const saveTastingConsumption = async (record: InventoryMovement) => {
    try {
      await adminRequest(
        `/degustaciones/movement/${encodeURIComponent(record.id)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ record }),
        },
      );
      setEditingDegustacion(null);
      notify("Degustación actualizada y stock de Almacén recalculado");
      return true;
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "No se pudo editar la degustación",
        true,
      );
      return false;
    }
  };
  const deleteTastingConsumption = async (consumo: InventoryMovement) => {
    if (
      !window.confirm(
        `¿Eliminar la degustación de ${consumo.actorName} por ${consumo.quantity} unidad${consumo.quantity === 1 ? "" : "es"}? La cantidad volverá al Almacén correspondiente.`,
      )
    )
      return;
    try {
      await adminRequest(
        `/degustaciones/movement/${encodeURIComponent(consumo.id)}`,
        { method: "DELETE" },
      );
      notify("Degustación eliminada y stock de Almacén restaurado");
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo eliminar la degustación",
        true,
      );
    }
  };
  const cleanupCatalogs = async () => {
    if (
      !window.confirm(
        "Se eliminarán definitivamente todos los mercados, clientes, ventas, marcaciones, inventario, canjes, asignaciones, cierres y usuarios que no sean ANALISTA. Los precios y el usuario ANALISTA se conservarán. ¿Empezar desde cero?",
      )
    )
      return;
    try {
      await adminRequest("/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation: "LIMPIAR_MERCADOS_CLIENTES_CANJES",
        }),
      });
      safeStorageRemove(DEFAULT_STOCK_SEED_KEY);
      notify("Marcaciones, inventario y demás datos operativos eliminados.");
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : "No se pudo limpiar la información",
        true,
      );
    }
  };
  const filteredClients = clients.filter((client) =>
    matchesTableSearch(query, [
      client.id,
      client.code,
      client.name,
      client.category || "SIN CATEGORÍA",
      client.phone || "No registrado",
      client.status,
      marketMap[client.marketId]?.name || "No identificado",
      marketMap[client.marketId]?.district,
    ]),
  );
  const catalogProducts = normalizedProducts(productPrices);
  const filteredProducts = catalogProducts.filter((product) =>
    matchesTableSearch(productSearch, [
      product.sku,
      product.product,
      product.brand,
      product.presentation,
      product.unitMeasure,
      product.weightKg,
      product.unitsPerPlancha,
      product.unitPrice,
      product.saleModes?.join(" "),
      product.status,
    ]),
  );
  const filteredCategories = categories.filter((category) =>
    matchesTableSearch(categorySearch, [
      category.id,
      category.name,
      category.status,
      clients.filter((client) => client.category === category.id).length,
    ]),
  );
  const searchedMarkets = markets.filter((market) =>
    matchesTableSearch(marketSearch, [
      market.id,
      market.name,
      market.region,
      market.department,
      market.province,
      market.district,
      market.warehouseId ? marketWarehouseMap[market.warehouseId] || market.warehouseId : "SIN ALMACÉN",
      marketAssignmentSummary[market.id]?.clients || 0,
      marketAssignmentSummary[market.id]?.promoters || 0,
    ]),
  );
  const searchedUsers = visibleUsers.filter((current) =>
    matchesTableSearch(userSearch, [
      current.id,
      current.dni,
      current.name,
      current.roleLabel || current.role,
      current.status,
      current.marketId
        ? marketMap[current.marketId]?.name || "Mercado asignado"
        : current.clientId
          ? "Cliente vinculado"
          : "Sin asignación",
      isPromoterRole(current.role)
        ? `${userTastingStock(current)} degustación ${redemptionStockText(userRedemptionStock(current))}`
        : "No aplica",
    ]),
  );
  // Marcaciones: solo con su pestaña abierta y cuando cambian los datos o el filtro.
  const searchedAttendance = useMemo(() => tab !== "marcaciones" ? [] as typeof orderedAttendance : orderedAttendance.filter((item) => {
    if (!matchesCascade(attendanceCascade, item, marketMap)) return false;
    const promoter = users.find((x) => x.id === item.promoterId);
    const market = marketMap[item.marketId];
    return matchesTableSearch(attendanceSearch, [
      item.id,
      clients.find((x) => x.id === item.clientId)?.name || "Tienda",
      market?.name || "Mercado no identificado",
      promoter?.name || "Promotor no identificado",
      promoter?.dni,
      item.promoterRole || promoter?.role || "Rol no identificado",
      item.type,
      market?.department || "No identificado",
      market?.district,
      formatDate(item.date),
      item.date,
      item.status,
      item.photo,
    ]);
  }), [tab, orderedAttendance, attendanceCascade, attendanceSearch, marketMap, users, clients]);
  const searchedClosures = useMemo(() => tab !== "marcaciones" ? [] as typeof automaticClosures : automaticClosures.filter((item) =>
    matchesCascade(attendanceCascade, item, marketMap) &&
    matchesTableSearch(attendanceSearch, [
      item.id,
      clients.find((x) => x.id === item.clientId)?.name ||
        "Cliente no identificado",
      users.find((x) => x.id === item.promoterId)?.name ||
        "Promotor no identificado",
      marketMap[item.marketId]?.name || "Mercado no identificado",
      formatDate(item.date),
      item.date,
      item.evidence || "Cierre automático",
      "AUTOMÁTICO",
    ]),
  ), [tab, automaticClosures, attendanceCascade, attendanceSearch, marketMap, users, clients]);
  // Ventas: se calcula solo con la pestaña Ventas abierta y solo cuando cambian los datos o el filtro
  // (antes se recorrían todas las ventas en cada redibujo de cualquier pestaña).
  const filteredAdminSales = useMemo(() => {
    if (tab !== "ventas") return [] as Sale[];
    const query = salesQuery.trim().toLowerCase();
    const usersById = new Map(users.map((item) => [item.id, item]));
    const clientsById = new Map(clients.map((item) => [item.id, item]));
    return sales.filter((sale) => {
      if (!matchesCascade(salesCascade, sale, marketMap)) return false;
      if (!query) return true;
      const promoter = usersById.get(sale.promoterId);
      const client = clientsById.get(sale.clientId);
      const market = marketMap[sale.marketId];
      const products = saleExportBreakdown(sale, productPrices)
        .map((item) => item.label)
        .join(" ");
      return `${sale.id} ${client?.name || ""} ${market?.name || ""} ${promoter?.name || ""} ${promoter?.dni || ""} ${products} ${sale.mode} ${sale.bonus || ""}`
        .toLowerCase()
        .includes(query);
    });
  }, [tab, sales, users, clients, marketMap, productPrices, salesCascade, salesQuery]);
  // La tabla dibuja de a 100 ventas ("Ver más"): antes dibujaba las ~10 mil con sus fotos.
  const [salesShown, setSalesShown] = useState(SALES_PAGE_SIZE);
  const [attendanceShown, setAttendanceShown] = useState(SALES_PAGE_SIZE);
  useEffect(() => setAttendanceShown(SALES_PAGE_SIZE), [attendanceSearch, attendanceCascade, tab]);
  useEffect(() => setSalesShown(SALES_PAGE_SIZE), [salesQuery, salesCascade, tab]);
  const adminCanjes: AdminCanje[] = useMemo(() => tab !== "canjes" ? [] : [
    ...sales
      .filter((sale) => Boolean(effectiveSaleBonus(sale)))
      .map((sale) => ({
        id: `CAN-${sale.id}`,
        marketId: sale.marketId,
        kind: "CANJE" as const,
        itemId: undefined,
        quantity: effectiveSaleRedemptionCount(sale) || 1,
        actorId: sale.promoterId,
        actorName:
          users.find((current) => current.id === sale.promoterId)?.name ||
          "Promotor",
        promoterId: sale.promoterId,
        canjeProductLabel: effectiveSaleBonus(sale),
        canjeComponents: effectiveSaleRedemptionRequirements(sale),
        date: sale.date,
        status: sale.status,
        source: "sale" as const,
        canjeId: `CAN-${sale.id}`,
        sale,
      })),
  ], [tab, sales, users]);
  const tastingConsumptions = useMemo(
    () =>
      tab !== "degustacion"
        ? []
        : movements
            .filter((movement) => movement.kind === "DEGUSTACION")
            .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)),
    [tab, movements],
  );
  const pendingTradeCount = tradeApprovals.filter((item) => item.status === "PENDIENTE").length;
  const tabs = [
    ["inicio", "Resumen"],
    ["mercados", "Mercados"],
    ...(["ADMIN", "ANALISTA"].includes(user.role)
      ? [
          ["almacen", "Almacén"],
          ["traslados", "Traslados"],
        ]
      : []),
    ["usuarios", "Usuarios"],
    ["clientes", "Clientes"],
    ...(canManageCatalogs
      ? [
          ["marcas", "Marcas"],
          ["categorias", "Categorías"],
          // Antes estaba solo en el menú del coordinador (donde nunca aparecía).
          ["dinamicas", "Dinámicas"],
          ["tabla-canjes", "Tabla Canjes"],
        ]
      : []),
    ["canjes", "Canjes"],
    ["degustacion", "Degustación"],
    ["asignaciones", "Asignaciones"],
    ["ventas", "Ventas"],
    ...(["ADMIN", "ANALISTA"].includes(user.role)
      ? [
          ["aprobaciones-trade", "Aprobaciones Trade"],
        ]
      : []),
    ["marcaciones", "Marcaciones"],
  ];
  return (
    <main className="workspace">
      {/* El saludo está en la barra superior, junto a Noche/Día. */}
      {["ADMIN", "ANALISTA"].includes(user.role) && <MissingAttendanceAlert user={user} notify={notify} />}
      <nav className="tabs tabs-grouped" aria-label="Módulos">
        {analystTabGroups.map((group) => {
          const groupTabs = tabs.filter(([value]) => (analystTabGroupOf[value] || "operacion") === group.id);
          if (!groupTabs.length) return null;
          return (
            <div className="tabs-group" key={group.id} role="group" aria-label={group.label}>
              <span className="tabs-group-label">{group.label}</span>
              {groupTabs.map(([value, label]) => (
                <button
                  key={value}
                  className={`tab ${tab === value ? "active" : ""}`}
                  onClick={() => setTab(value)}
                  data-testid={`tab-${value}`}
                >
                  {label}
                  {value === "aprobaciones-trade" && pendingTradeCount > 0 && (
                    <span className="tab-count" aria-label={`${pendingTradeCount} pendientes`}>{pendingTradeCount}</span>
                  )}
                </button>
              ))}
            </div>
          );
        })}
      </nav>
      {tab === "inicio" && (
        <AnalystToday
          canEdit={["ADMIN", "ANALISTA"].includes(user.role)}
          markets={markets}
          users={users}
          assignments={assignments}
          sales={sales}
          attendance={attendance}
          warehouses={marketWarehouses}
          pendingTradeApprovals={pendingTradeCount}
          onTab={setTab}
          onCreate={(what) => {
            if (what === "sale") {
              setTab("ventas");
              setNewAdminSale(true);
            } else setModal(what);
          }}
        />
      )}
      {tab === "inicio" && (
        <SalesDashboard
          sales={sales}
          markets={markets}
          users={users}
          movements={movements}
          productPrices={productPrices}
          onViewSales={() => setTab("ventas")}
          onExport={exportSummary}
        />
      )}
      {tab === "almacen" && <WarehouseCatalog notify={notify} user={user} />}
      {tab === "traslados" && (
        <WarehouseTransfersModule user={user} notify={notify} />
      )}
      {tab === "mercados" && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Mercados</h2>
              <p>Catálogo almacenado en DigitalOcean PostgreSQL.</p>
            </div>
            <div className="panel-actions">
              <Btn variant="outline" onClick={exportMarkets} testId="button-export-markets">
                <Download /> Descargar
              </Btn>
              <CsvImportButton label="Importar mercados" onImport={importMarketsFile} testId="button-import-markets" />
              <Btn
                onClick={() => setModal("market")}
                testId="button-new-market"
              >
                <Plus /> Nuevo mercado
              </Btn>
            </div>
          </div>
          <div className="panel-body">
            <TableSearch
              value={marketSearch}
              onChange={setMarketSearch}
              fields="Código, nombre, región, departamento, provincia, distrito, almacén y cantidades de clientes y promotores."
              count={searchedMarkets.length}
              total={markets.length}
            />
            <div className="module-table-wrap">
              <div className="module-table">
                <div className="module-table-row module-table-header cols-9">
                  <span>Mercado</span>
                  <span>Región</span>
                  <span>Departamento</span>
                  <span>Provincia</span>
                  <span>Distrito</span>
                  <span>Almacén</span>
                  <span>Clientes</span>
                  <span>Promotores</span>
                  <span>Acciones</span>
                </div>
                {searchedMarkets.map((market) => (
                  <div className="module-table-row cols-9" key={market.id}>
                    <span>
                      <strong>{market.name}</strong>
                      <small>{market.id}</small>
                    </span>
                    <span>
                      <strong>{market.region || "—"}</strong>
                    </span>
                    <span>{market.department}</span>
                    <span>{market.province}</span>
                    <span>{market.district}</span>
                    <span><strong>{market.warehouseId ? marketWarehouseMap[market.warehouseId] || market.warehouseId : "SIN ALMACÉN"}</strong></span>
                    <span>
                      <strong>
                        {marketAssignmentSummary[market.id]?.clients || 0}
                      </strong>
                    </span>
                    <span>
                      <strong>
                        {marketAssignmentSummary[market.id]?.promoters || 0}
                      </strong>
                    </span>
                    <span className="module-table-actions">
                      <Btn
                        variant="outline"
                        onClick={() => editRecord("markets", market)}
                      >
                        <Pencil /> Editar
                      </Btn>
                      <Btn
                        variant="danger"
                        onClick={() => toggleRecordStatus("markets", market)}
                        testId={`button-delete-market-${market.id}`}
                      >
                        {market.status === "ACTIVO" ? "Inhabilitar" : "Habilitar"}
                      </Btn>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}
      {tab === "usuarios" && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Usuarios</h2>
              <p>Administra usuarios en DigitalOcean o importa un CSV.</p>
            </div>
            <div className="panel-actions">
              <CsvImportButton
                label="Importar usuarios"
                onImport={importUsers}
                testId="button-import-users"
              />
              <CsvExampleButton
                onDownload={downloadUsersExample}
                testId="button-example-users"
              />
              <Btn onClick={() => setModal("user")} testId="button-new-user">
                <Plus /> Nuevo usuario
              </Btn>
            </div>
          </div>
          <div className="panel-body">
            <TableSearch
              value={userSearch}
              onChange={setUserSearch}
              fields="Código, nombre, DNI, rol, asignación y estado."
              count={searchedUsers.length}
              total={visibleUsers.length}
            />
            <div className="import-hint">
              DigitalOcean PostgreSQL conserva identidad, acceso, rol y estado.
              El stock de Canjes y Degustación se administra exclusivamente desde Almacén.
            </div>
            <div className="module-table-wrap">
              <div className="module-table">
                <div className="module-table-row module-table-header cols-6">
                  <span>Usuario</span>
                  <span>DNI</span>
                  <span>Rol</span>
                  <span>Asignación</span>
                  <span>Estado</span>
                  <span>Acciones</span>
                </div>
                {searchedUsers.map((user) => (
                  <article className="module-table-row cols-6" key={user.id}>
                    <span>
                      <strong>{user.name}</strong>
                      <small>{user.id}</small>
                    </span>
                    <span>
                      <strong>{user.dni}</strong>
                    </span>
                    <span>
                      <strong>{user.roleLabel || user.role}</strong>
                    </span>
                    <span>
                      <strong>
                        {user.marketId
                          ? marketMap[user.marketId]?.name || "Mercado asignado"
                          : user.clientId
                            ? "Cliente vinculado"
                            : "Sin asignación"}
                      </strong>
                    </span>
                    <span>
                      <StatusPill status={user.status} />
                    </span>
                    <span className="module-table-actions">
                      <Btn
                        variant="outline"
                        onClick={() => editRecord("users", user)}
                      >
                        <Pencil /> Editar
                      </Btn>
                      <Btn
                        variant="danger"
                        onClick={() => toggleRecordStatus("users", user)}
                      >
                        {user.status === "ACTIVO" ? "Inhabilitar" : "Habilitar"}
                      </Btn>
                    </span>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}
      {tab === "clientes" && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Clientes</h2>
              <p>Administra los clientes en DigitalOcean o importa un CSV.</p>
            </div>
            <div className="panel-actions">
              <CsvImportButton
                label="Importar clientes"
                onImport={importClients}
                testId="button-import-clients"
              />
              <CsvExampleButton
                onDownload={downloadClientsExample}
                testId="button-example-clients"
              />
              <Btn
                onClick={() => setModal("client")}
                testId="button-new-client"
              >
                <Plus /> Nuevo cliente
              </Btn>
            </div>
          </div>
          <div className="panel-body sales-panel-body">
            <TableSearch
              value={query}
              onChange={setQuery}
              fields="Código, nombre, categoría, mercado, distrito, contacto y estado."
              count={filteredClients.length}
              total={clients.length}
            />
            {filteredClients.length ? (
              <div className="module-table-wrap">
                <div className="module-table">
                  <div className="module-table-row module-table-header cols-6">
                    <span>Código</span>
                    <span>Cliente</span>
                    <span>Categoría</span>
                    <span>Mercado</span>
                    <span>Contacto</span>
                    <span>Estado</span>
                    <span>Acciones</span>
                  </div>
                  {filteredClients.map((client) => (
                    <article
                      className="module-table-row cols-7"
                      key={client.id}
                    >
                      <span>
                        <b className="module-table-id">{client.code}</b>
                        <small>{client.id}</small>
                      </span>
                      <span>
                        <strong>{client.name}</strong>
                      </span>
                      <span>
                        <strong>{client.category || "SIN CATEGORÍA"}</strong>
                      </span>
                      <span>
                        <strong>
                          {marketMap[client.marketId]?.name ||
                            "No identificado"}
                        </strong>
                        <small>
                          {marketMap[client.marketId]?.district || "—"}
                        </small>
                      </span>
                      <span>
                        <strong>{client.phone || "No registrado"}</strong>
                      </span>
                      <span>
                        <StatusPill status={client.status} />
                      </span>
                      <span className="module-table-actions">
                        <Btn
                          variant="outline"
                          onClick={() => setEditingClient(client)}
                          testId={`button-edit-client-${client.id}`}
                        >
                          <Pencil /> Editar
                        </Btn>
                        <Btn
                          variant="danger"
                          onClick={() => void saveClientEdit({...client,status:client.status === "ACTIVO" ? "INACTIVO" : "ACTIVO"})}
                          testId={`button-delete-client-${client.id}`}
                        >
                          {client.status === "ACTIVO" ? "Inhabilitar" : "Habilitar"}
                        </Btn>
                      </span>
                    </article>
                  ))}
                </div>
              </div>
            ) : (
              <Empty
                title="No hay coincidencias"
                detail="Prueba con otro nombre, código o mercado."
              />
            )}
          </div>
        </section>
      )}
      {tab === "marcas" && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Marcas y productos</h2>
              <p>
                Catálogo maestro para Venta Unitaria, Planchas y agrupación del dashboard por Marca.
              </p>
            </div>
            <div className="panel-actions">
              <Btn variant="outline" onClick={exportBrands} testId="button-export-brands">
                <Download /> Descargar
              </Btn>
              <CsvImportButton
                label="Importar marcas"
                onImport={importBrandsFile}
                testId="button-import-brands"
              />
              <Btn onClick={() => setModal("product")} testId="button-new-brand-product">
                <Plus /> Nuevo producto
              </Btn>
            </div>
          </div>
          <div className="panel-body sales-panel-body">
            <TableSearch
              value={productSearch}
              onChange={setProductSearch}
              fields="SKU, presentación, producto, marca, medida unitaria, gramaje, unidades por plancha, modalidad y estado."
              count={filteredProducts.length}
              total={catalogProducts.length}
            />
            {filteredProducts.length ? (
              <div className="module-table-wrap">
                <div className="module-table">
                  <div className="module-table-row module-table-header cols-9">
                    <span>Presentación</span>
                    <span>Producto</span>
                    <span>Marca</span>
                    <span>Medida unitaria</span>
                    <span>Gramaje</span>
                    <span>Und. x plancha</span>
                    <span>Modalidad</span>
                    <span>Estado</span>
                    <span>Acciones</span>
                  </div>
                  {filteredProducts.map((product) => (
                    <article className="module-table-row cols-9" key={product.sku}>
                      <span>
                        <strong>{product.presentation || "BOLSA"}</strong>
                        <small>{product.sku}</small>
                      </span>
                      <span>
                        <strong>{product.product}</strong>
                      </span>
                      <span>
                        <strong>{product.brand}</strong>
                      </span>
                      <span>
                        <strong>{product.unitMeasure || 1}</strong>
                      </span>
                      <span>
                        <strong>{Math.round((product.weightKg || 0) * 1000)} Gr</strong>
                      </span>
                      <span>
                        <strong>
                          {product.saleModes?.includes("PLANCHAS")
                            ? product.unitsPerPlancha || 6
                            : "—"}
                        </strong>
                      </span>
                      <span>
                        <strong>{product.saleModes?.join(" · ")}</strong>
                      </span>
                      <span>
                        <StatusPill status={product.status || "ACTIVO"} />
                      </span>
                      <span className="module-table-actions">
                        <Btn
                          variant="outline"
                          onClick={() => setEditingProduct(product)}
                          testId={`button-edit-brand-${product.sku}`}
                        >
                          <Pencil /> Editar
                        </Btn>
                        <Btn
                          variant="danger"
                          onClick={() =>
                            saveCatalogProduct({...product,status:product.status === "INACTIVO" ? "ACTIVO" : "INACTIVO"})
                          }
                          testId={`button-delete-brand-${product.sku}`}
                        >
                          {product.status === "INACTIVO" ? "Habilitar" : "Inhabilitar"}
                        </Btn>
                      </span>
                    </article>
                  ))}
                </div>
              </div>
            ) : (
              <Empty
                title="No hay productos configurados"
                detail="Agrega el primer producto para utilizarlo en Ventas."
              />
            )}
          </div>
        </section>
      )}
      {tab === "categorias" && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Categorías de clientes</h2>
              <p>Las categorías activas aparecen al crear o editar clientes.</p>
            </div>
            <Btn onClick={() => setModal("category")}>
              <Plus /> Nueva categoría
            </Btn>
          </div>
          <div className="panel-body sales-panel-body">
            <TableSearch
              value={categorySearch}
              onChange={setCategorySearch}
              fields="Código, nombre, clientes relacionados y estado."
              count={filteredCategories.length}
              total={categories.length}
            />
            {filteredCategories.length ? (
              <div className="module-table-wrap">
                <div className="module-table">
                  <div className="module-table-row module-table-header cols-4">
                    <span>Código</span>
                    <span>Categoría</span>
                    <span>Clientes</span>
                    <span>Acciones</span>
                  </div>
                  {filteredCategories.map((category) => (
                    <article
                      className="module-table-row cols-4"
                      key={category.id}
                    >
                      <span>
                        <b className="module-table-id">{category.id}</b>
                      </span>
                      <span>
                        <strong>{category.name}</strong>
                        <small>
                          <StatusPill status={category.status} />
                        </small>
                      </span>
                      <span>
                        <strong>
                          {
                            clients.filter(
                              (client) => client.category === category.id,
                            ).length
                          }
                        </strong>
                        <small>clientes relacionados</small>
                      </span>
                      <span className="module-table-actions">
                        <Btn
                          variant="outline"
                          onClick={() => setEditingCategory(category)}
                        >
                          <Pencil /> Editar
                        </Btn>
                        <Btn
                          variant="danger"
                          onClick={() =>
                            saveCatalogCategory({...category,status:category.status === "ACTIVO" ? "INACTIVO" : "ACTIVO"})
                          }
                        >
                          {category.status === "ACTIVO" ? "Inhabilitar" : "Habilitar"}
                        </Btn>
                      </span>
                    </article>
                  ))}
                </div>
              </div>
            ) : (
              <Empty
                title="No hay categorías"
                detail="Agrega la primera categoría o limpia el buscador."
              />
            )}
          </div>
        </section>
      )}
      {tab === "dinamicas" && <CanjeDynamicsModule user={user} notify={notify} markets={markets} warehouseNames={marketWarehouseMap} />}
      {tab === "tabla-canjes" && (
        <RedemptionRulesModule
          user={user}
          productPrices={productPrices}
          notify={notify}
        />
      )}
      {tab === "canjes" && (
        <AdminCanjesModule
          onEdit={(record) => {
            const sale =
              record.sale ||
              sales.find((sale) => record.id.startsWith(`CAN-${sale.id}-`));
            if (sale) setEditingSale(sale);
            else editRecord("movements", record);
          }}
          canjes={adminCanjes}
          marketMap={marketMap}
          users={users}
          onDelete={async (record) => {
            const linked =
              record.sale ||
              sales.find((sale) => record.id.startsWith(`CAN-${sale.id}-`));
            if (linked) {
              if (
                window.confirm(
                  "¿Eliminar el canje de esta venta y devolver sus productos al stock?",
                )
              )
                await saveSaleEdit(
                  {
                    ...linked,
                    bonus: undefined,
                    redemptionCount: 0,
                    redemptionItems: undefined,
                    exchangePhoto: undefined,
                  },
                  { receipt: null, exchange: null },
                );
            } else await deleteRecord("movements", record);
          }}
          onCleanup={cleanupCatalogs}
          canCleanup={user.role === "ADMIN"}
          notify={notify}
        />
      )}
      {tab === "degustacion" && (
        <AdminDegustacionesModule
          onEdit={(record) => setEditingDegustacion(record)}
          consumos={tastingConsumptions}
          users={users}
          marketMap={marketMap}
          closures={closures}
          onDeleteConsumo={(record) => void deleteTastingConsumption(record)}
        />
      )}
      {tab === "asignaciones" && (
        <AssignmentModule
          user={user}
          markets={markets}
          users={users}
          clients={clients}
          assignments={assignments}
          setAssignments={setAssignments}
          setUsers={setUsers}
          notify={notify}
        />
      )}
      {tab === "aprobaciones-trade" && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Aprobaciones Trade</h2>
              <p>Solicitudes mayores a 80 planchas. Solo las aprobadas se convierten en ventas.</p>
            </div>
            <Btn variant="outline" onClick={() => void loadTradeApprovals()} disabled={tradeApprovalsLoading}>
              <RefreshCw className={tradeApprovalsLoading ? "spin" : ""} /> Actualizar
            </Btn>
          </div>
          <div className="panel-body">
            {tradeApprovals.length ? (
              <div className="record-list">
                {tradeApprovals.map((approval) => {
                  const sale = approval.sale;
                  const promoter = users.find((item) => item.id === approval.promoterId);
                  const client = clients.find((item) => item.id === approval.clientId);
                  return (
                    <article className="record" key={approval.id}>
                      <span className="record-icon"><ShieldCheck /></span>
                      <div className="record-main">
                        <strong>{promoter?.name || "Promotor"} · {sale.planchas || 0} planchas</strong>
                        <small>{client?.name || approval.clientId} · {marketMap[approval.marketId]?.name || approval.marketId}</small>
                        <em>
                          {formatSoles(sale.amountSoles)} · {formatDate(approval.requestedAt)} ·{" "}
                          {sale.redemptionRuleName
                            ? `${sale.redemptionRuleName} · ${sale.bonus || "Sin canje"}`
                            : sale.bonus || "Sin canje"}
                        </em>
                        <div className="record-photos">
                          <PhotoThumbnail label="Boleta" src={sale.receiptPhoto} />
                          {sale.exchangePhoto && <PhotoThumbnail label="Cliente/Canje" src={sale.exchangePhoto} />}
                        </div>
                      </div>
                      <StatusPill status={approval.status} />
                      {approval.status === "PENDIENTE" && (
                        <span className="module-table-actions">
                          <Btn onClick={() => void resolveTradeApproval(approval, "APROBADA")}><Check /> Aprobar</Btn>
                          <Btn variant="danger" onClick={() => void resolveTradeApproval(approval, "RECHAZADA")}><X /> Rechazar</Btn>
                        </span>
                      )}
                    </article>
                  );
                })}
              </div>
            ) : (
              <Empty title="Sin solicitudes Trade" detail="Las ventas de 80 planchas o más aparecerán aquí antes de convertirse en ventas." />
            )}
          </div>
        </section>
      )}
      {tab === "ventas" && (
        <section className="panel sales-console">
          <div className="panel-header">
            <div>
              <h2>Ventas y evidencias</h2>
              <p>Ordenadas desde la venta más reciente hasta la más antigua.</p>
            </div>
            {["ADMIN", "ANALISTA"].includes(user.role) && (
              <Btn onClick={() => setNewAdminSale(true)}>
                <Plus /> Registrar venta de promotor
              </Btn>
            )}
            <Btn variant="outline" onClick={exportSales}>
              <Download /> Descargar
            </Btn>
          </div>
          <div className="panel-body sales-panel-body">
            <CascadeFilterBar
              value={salesCascade}
              onChange={setSalesCascade}
              markets={markets}
              clients={clients}
              users={users}
              records={sales}
              shown={filteredAdminSales.length}
              total={sales.length}
              noun="ventas"
              testId="filters-sales"
            />
            <div className="sales-console-search">
              <Search />
              <Input
                value={salesQuery}
                onChange={setSalesQuery}
                placeholder="Buscar ticket, producto, tienda o promotor"
                testId="input-search-sales"
              />
            </div>
            {filteredAdminSales.length ? (
              <div className="sales-table-scroll">
                <div className="sales-dark-table">
                  <div className="sales-dark-row sales-dark-header">
                    <span>Ticket</span>
                    <span>Producto</span>
                    <span>Total</span>
                    <span>Tienda</span>
                    <span>Empleado</span>
                    <span>Canje</span>
                    <span>Evidencias</span>
                    <span>Fecha y hora</span>
                    <span>Acciones</span>
                  </div>
                  {filteredAdminSales.slice(0, salesShown).map((sale) => {
                    const promoter = users.find(
                      (item) => item.id === sale.promoterId,
                    );
                    const client = clients.find(
                      (item) => item.id === sale.clientId,
                    );
                    const products = saleExportBreakdown(sale, productPrices);
                    return (
                      <article className="sales-dark-row" key={sale.id}>
                        <span className="sales-ticket">
                          <b>{sale.id}</b>
                          <small>{sale.status}</small>
                        </span>
                        <span className="sales-product">
                          <i>
                            <ShoppingBag />
                          </i>
                          <span>
                            <strong>
                              {products.map((item) => item.label).join(" · ") ||
                                sale.mode}
                            </strong>
                            <small>
                              {sale.units} unidades · {sale.mode}
                            </small>
                          </span>
                        </span>
                        <span className="sales-total">
                          <strong>{formatSoles(sale.amountSoles)}</strong>
                          <small>{sale.units} und.</small>
                        </span>
                        <span>
                          <strong>{client?.name || "Tienda"}</strong>
                          <small>
                            {marketMap[sale.marketId]?.name ||
                              "Mercado no identificado"}
                            <br />
                            {saleMarketLocationText(sale, markets)}
                          </small>
                        </span>
                        <span>
                          <strong>
                            {promoter?.name || "Promotor no identificado"}
                          </strong>
                          <small>
                            DNI {promoter?.dni || "—"}
                            <br />
                            {sale.promoterRoleLabel ||
                              promoter?.roleLabel ||
                              sale.promoterRole ||
                              promoter?.role ||
                              "Rol no identificado"}
                          </small>
                        </span>
                        <span>
                          {effectiveSaleBonus(sale) ? (
                            <b className="sales-flag yes">SÍ</b>
                          ) : (
                            <b className="sales-flag no">NO</b>
                          )}
                          <small>
                            {effectiveSaleBonus(sale)
                              ? `${effectiveSaleRedemptionCount(sale) || 1} · ${effectiveSaleBonus(sale)}`
                              : "Sin canje"}
                          </small>
                          {effectiveSaleBonus(sale) || normalizeCanjeProgram(sale.canjeProgram) === NO_CANJE_PROGRAM_ID ? (
                            <small
                              className="sales-canje-exc has-color"
                              style={dynColorStyle(programGroupColor(normalizeCanjeProgram(sale.canjeProgram)))}
                              data-testid={`sale-dynamic-${sale.id}`}
                            >
                              {programFullLabel(normalizeCanjeProgram(sale.canjeProgram))}
                            </small>
                          ) : null}
                        </span>
                        <span className="sales-evidence">
                          <PhotoThumbnail
                            label="Boleta"
                            src={sale.receiptPhoto}
                          />
                          {sale.exchangePhoto && (
                            <PhotoThumbnail
                              label="Canje"
                              src={sale.exchangePhoto}
                            />
                          )}
                        </span>
                        <span>
                          <strong>{formatDate(sale.date)}</strong>
                          {sale.comment && (
                            <small title={sale.comment}>{sale.comment}</small>
                          )}
                        </span>
                        <span className="sales-row-actions">
                          <Btn
                            variant="outline"
                            onClick={() => setEditingSale(sale)}
                            testId={`button-edit-sale-${sale.id}`}
                          >
                            <Pencil /> Editar
                          </Btn>
                          <Btn
                            variant="danger"
                            onClick={() => deleteSale(sale)}
                            testId={`button-delete-sale-${sale.id}`}
                          >
                            <Trash2 /> Eliminar
                          </Btn>
                        </span>
                      </article>
                    );
                  })}
                </div>
                {filteredAdminSales.length > salesShown && (
                  <div className="sales-more">
                    <span>
                      Mostrando {salesShown.toLocaleString("es-PE")} de {filteredAdminSales.length.toLocaleString("es-PE")} ventas
                    </span>
                    <Btn variant="outline" onClick={() => setSalesShown((current) => current + SALES_PAGE_SIZE)} testId="button-sales-more">
                      Ver {Math.min(SALES_PAGE_SIZE, filteredAdminSales.length - salesShown)} más
                    </Btn>
                  </div>
                )}
              </div>
            ) : (
              <Empty
                title={
                  sales.length ? "No hay coincidencias" : "Aún no hay ventas"
                }
                detail={
                  sales.length
                    ? "Prueba con otro ticket, producto, tienda o promotor."
                    : "Las ventas aparecerán aquí cuando sean registradas."
                }
              />
            )}
          </div>
        </section>
      )}
      {tab === "marcaciones" && (
        <>
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Marcaciones de asistencia</h2>
                <p>Ordenadas desde la más reciente hasta la más antigua.</p>
              </div>
              <Btn variant="outline" onClick={exportAttendance}>
                <Download /> Descargar
              </Btn>
            </div>
            <div className="panel-body">
              <CascadeFilterBar
                value={attendanceCascade}
                onChange={setAttendanceCascade}
                markets={markets}
                clients={clients}
                users={users}
                records={[...orderedAttendance, ...automaticClosures]}
                shown={searchedAttendance.length + searchedClosures.length}
                total={orderedAttendance.length + automaticClosures.length}
                noun="marcaciones"
                testId="filters-attendance"
              />
              <TableSearch
                value={attendanceSearch}
                onChange={setAttendanceSearch}
                fields="Código, tienda, mercado, promotor, DNI, rol, evento, ubicación, evidencia, fecha y estado. Incluye cierres automáticos."
                count={searchedAttendance.length + searchedClosures.length}
                total={orderedAttendance.length + automaticClosures.length}
              />
              {searchedAttendance.length ? (
                <div className="module-table-wrap">
                  <div className="module-table">
                    <div className="module-table-row module-table-header attendance-columns">
                      <span>Código</span>
                      <span>Tienda</span>
                      <span>Promotor</span>
                      <span>Evento</span>
                      <span>Ubicación</span>
                      <span>Evidencia y fecha</span>
                      <span>Estado</span>
                      <span>Acciones</span>
                    </div>
                    {searchedAttendance.slice(0, attendanceShown).map((item) => {
                      const promoter = users.find(
                        (user) => user.id === item.promoterId,
                      );
                      const market = marketMap[item.marketId];
                      return (
                        <article
                          className="module-table-row attendance-columns"
                          key={item.id}
                        >
                          <span>
                            <b className="module-table-id">{item.id}</b>
                          </span>
                          <span>
                            <strong>
                              {clients.find(
                                (client) => client.id === item.clientId,
                              )?.name || "Tienda"}
                            </strong>
                            <small>
                              {market?.name || "Mercado no identificado"}
                            </small>
                          </span>
                          <span>
                            <strong>
                              {promoter?.name || "Promotor no identificado"}
                            </strong>
                            <small>
                              DNI {promoter?.dni || "—"} ·{" "}
                              {item.promoterRole ||
                                promoter?.role ||
                                "Rol no identificado"}
                            </small>
                          </span>
                          <span>
                            <b
                              className={`sales-flag ${item.type === "ENTRADA" ? "yes" : "no"}`}
                            >
                              {item.type}
                            </b>
                          </span>
                          <span>
                            <strong>
                              {market?.department || "No identificado"}
                            </strong>
                            <small>{market?.district || "—"}</small>
                          </span>
                          <span className="sales-evidence">
                            <PhotoThumbnail
                              label={
                                item.type === "ENTRADA" ? "Entrada" : "Salida"
                              }
                              src={item.photo}
                            />
                            <small>{formatDate(item.date)}</small>
                          </span>
                          <span>
                            <StatusPill status={item.status} />
                          </span>
                          <span className="module-table-actions">
                            <Btn
                              variant="outline"
                              onClick={() => editRecord("attendance", item)}
                            >
                              <Pencil /> Editar
                            </Btn>
                            <Btn
                              variant="danger"
                              onClick={() => deleteRecord("attendance", item)}
                            >
                              <Trash2 /> Eliminar
                            </Btn>
                          </span>
                        </article>
                      );
                    })}
                  </div>
                  {searchedAttendance.length > attendanceShown && (
                    <div className="sales-more">
                      <span>
                        Mostrando {attendanceShown.toLocaleString("es-PE")} de {searchedAttendance.length.toLocaleString("es-PE")} marcaciones
                      </span>
                      <Btn variant="outline" onClick={() => setAttendanceShown((current) => current + SALES_PAGE_SIZE)} testId="button-attendance-more">
                        Ver {Math.min(SALES_PAGE_SIZE, searchedAttendance.length - attendanceShown)} más
                      </Btn>
                    </div>
                  )}
                </div>
              ) : (
                <Empty
                  title={
                    attendanceSearch
                      ? "No hay marcaciones coincidentes"
                      : "Aún no hay marcaciones"
                  }
                  detail="Prueba con otro término o limpia el buscador."
                />
              )}
            </div>
          </section>
          {searchedClosures.length > 0 && (
            <section className="panel">
              <div className="panel-header">
                <div>
                  <h2>Evidencia de cierres automáticos</h2>
                  <p>
                    Generados a las 11:59 p. m. cuando faltó el cierre manual.
                  </p>
                </div>
              </div>
              <div className="panel-body">
                <div className="module-table-wrap">
                  <div className="module-table">
                    <div className="module-table-row module-table-header cols-4">
                      <span>Tienda</span>
                      <span>Promotor</span>
                      <span>Mercado y fecha</span>
                      <span>Estado</span>
                    </div>
                    {searchedClosures.map((closure) => {
                      const promoter = users.find(
                        (current) => current.id === closure.promoterId,
                      );
                      const market = marketMap[closure.marketId];
                      const client = clients.find(
                        (current) => current.id === closure.clientId,
                      );
                      return (
                        <article
                          className="module-table-row cols-4"
                          key={closure.id}
                        >
                          <span>
                            <strong>
                              {client?.name || "Cliente no identificado"}
                            </strong>
                            <small>{closure.id}</small>
                          </span>
                          <span>
                            <strong>
                              {promoter?.name || "Promotor no identificado"}
                            </strong>
                          </span>
                          <span>
                            <strong>
                              {market?.name || "Mercado no identificado"}
                            </strong>
                            <small>
                              {formatDate(closure.date)} ·{" "}
                              {closure.evidence || "Cierre automático"}
                            </small>
                          </span>
                          <span>
                            <span className="status pending">AUTOMÁTICO</span>
                          </span>
                        </article>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>
          )}
        </>
      )}
      {modal === "user" && (
        <NewUserModal
          markets={marketOptions}
          clients={clients}
          onSave={saveUser}
          close={() => setModal(null)}
        />
      )}
      {modal === "market" && (
        <NewMarketModal onSave={saveMarket} close={() => setModal(null)} />
      )}
      {newAdminSale && ["ADMIN", "ANALISTA"].includes(user.role) && (
        <Modal
          className="admin-sale-modal"
          title="Registrar venta de promotor"
          detail="La venta y sus canjes se asignan al promotor seleccionado. Fecha y hora de Perú."
          close={() => setNewAdminSale(false)}
        >
          {adminPromoterId && !adminMarkets.length && (
            <p className="modal-hint">
              Este promotor no tiene mercados activos asignados. Revisa el
              módulo Asignaciones.
            </p>
          )}
          {adminMarketId && !adminClients.length && (
            <p className="modal-hint">
              Este promotor no tiene clientes activos asignados en el mercado
              seleccionado.
            </p>
          )}
          <div className="form-grid">
            <SelectField
              label="Promotor *"
              value={adminPromoterId}
              onChange={(value) => {
                setAdminPromoterId(value);
                setAdminMarketId("");
                setAdminClientId("");
              }}
              placeholder="Seleccionar promotor"
              items={visibleUsers
                .filter(
                  (person) =>
                    isPromoterRole(person.role) && person.status === "ACTIVO",
                )
                .map((person) => ({
                  value: person.id,
                  label: `${person.name} · ${person.roleLabel || person.role} · ${person.dni}`,
                }))}
            />
            <SelectField
              label="Mercado *"
              value={adminMarketId}
              onChange={(value) => {
                setAdminMarketId(value);
                setAdminClientId("");
              }}
              placeholder={
                adminPromoterId
                  ? "Seleccionar mercado asignado"
                  : "Primero selecciona un promotor"
              }
              items={adminMarkets.map((item) => ({
                value: item.id,
                label: `${item.name} · ${item.district}`,
              }))}
            />
            <SelectField
              label="Cliente *"
              value={adminClientId}
              onChange={setAdminClientId}
              placeholder="Seleccionar cliente"
              items={adminClients.map((person) => ({
                value: person.id,
                label: `${person.code} · ${person.name}`,
              }))}
            />
            <Field label="Fecha y hora de la venta (Perú) *">
              <input
                className="input"
                type="datetime-local"
                value={adminSaleDate}
                onChange={(event) => setAdminSaleDate(event.target.value)}
              />
            </Field>
          </div>
          {adminPromoterId &&
            adminMarkets.some((item) => item.id === adminMarketId) &&
            adminClients.some((item) => item.id === adminClientId) &&
            users.some((person) => person.id === adminPromoterId) && (
              <PromoterApp
                key={`${adminPromoterId}:${adminMarketId}:${adminClientId}`}
                user={users.find((person) => person.id === adminPromoterId)!}
                markets={markets}
                clients={adminClients}
                assignments={assignments}
                productPrices={productPrices}
                sales={sales}
                setSales={setSales}
                attendance={attendance}
                setAttendance={setAttendance}
                inventory={inventory}
                setInventory={setInventory}
                movements={movements}
                setMovements={setMovements}
                notify={notify}
                onSessionSelection={() => {}}
                onUpdateUser={() => {}}
                onLogout={() => {}}
                enqueueEvidencePhoto={() => {}}
                administrative={{
                  marketId: adminMarketId,
                  clientId: adminClientId,
                  date: adminSaleDate,
                  close: () => setNewAdminSale(false),
                  save: async (sale) => {
                    await adminRequest("/sales", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ sale }),
                    });
                    setNewAdminSale(false);
                    notify("Venta del promotor guardada en la base de datos.");
                  },
                }}
              />
            )}
        </Modal>
      )}
      {modal === "client" && (
        <NewClientModal
          markets={marketOptions}
          categories={categories}
          onSave={saveClient}
          close={() => setModal(null)}
        />
      )}
      {recordEdit && (
        <RecordEditModal
          target={recordEdit}
          markets={markets}
          users={users}
          clients={clients}
          warehouses={marketWarehouses}
          save={saveRecord}
          close={() => setRecordEdit(null)}
        />
      )}
      {editingClient && (
        <EditClientModal
          client={editingClient}
          markets={marketOptions}
          categories={categories}
          onSave={saveClientEdit}
          close={() => setEditingClient(null)}
        />
      )}
      {editingSale && (
        <SaleEditModal
          sale={editingSale}
          clients={clients}
          markets={markets}
          promoter={users.find((item) => item.id === editingSale.promoterId)}
          warehouses={marketWarehouses}
          onSave={saveSaleEdit}
          close={() => setEditingSale(null)}
        />
      )}
      {editingDegustacion && (
        <DegustacionEditModal
          record={editingDegustacion}
          onSave={saveTastingConsumption}
          close={() => setEditingDegustacion(null)}
        />
      )}
      {(modal === "product" || editingProduct) && (
        <CatalogProductModal
          product={editingProduct || undefined}
          onSave={saveCatalogProduct}
          close={() => {
            setModal(null);
            setEditingProduct(null);
          }}
        />
      )}
      {(modal === "category" || editingCategory) && (
        <CatalogCategoryModal
          category={editingCategory || undefined}
          onSave={saveCatalogCategory}
          close={() => {
            setModal(null);
            setEditingCategory(null);
          }}
        />
      )}
    </main>
  );
}

type PromoterModule = "INICIO" | "MARCACIONES" | "VENTAS";
function PromoterNav({
  active,
  onChange,
}: {
  active: PromoterModule;
  onChange: (value: PromoterModule) => void;
}) {
  return (
    <aside className="promoter-nav" aria-label="Menú del promotor">
      <p className="nav-label">TAREAS DIARIAS</p>
      <button
        className={active === "INICIO" ? "active" : ""}
        onClick={() => onChange("INICIO")}
        data-testid="nav-inicio"
      >
        <House /> Inicio
      </button>
      <button
        className={active === "MARCACIONES" ? "active" : ""}
        onClick={() => onChange("MARCACIONES")}
        data-testid="nav-marcaciones"
      >
        <Clock3 /> Marcaciones
      </button>
      <button
        className={active === "VENTAS" ? "active" : ""}
        onClick={() => onChange("VENTAS")}
        data-testid="nav-ventas"
      >
        <ShoppingBag /> Ventas
      </button>
    </aside>
  );
}

// Hora y fecha de Lima para la pantalla de inicio del promotor.
const limaTime = (value: string | Date) =>
  new Date(value).toLocaleTimeString("es-PE", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Lima",
  });
const limaLongDate = (value: Date) =>
  new Intl.DateTimeFormat("es-PE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "America/Lima",
  }).format(value);
function elapsedLabel(from: string, now: Date) {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(from).getTime()) / 60000));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}
function saleSummaryLabel(sale: Sale) {
  const planchas = Number(sale.planchas);
  if (sale.mode === "PLANCHAS" && Number.isFinite(planchas) && planchas > 0)
    return `${planchas} plancha${planchas === 1 ? "" : "s"}`;
  // Ventas antiguas sin número de planchas guardado: se muestran por unidades.
  const units = Number(sale.units) || 0;
  return `${units} unidad${units === 1 ? "" : "es"}`;
}

/**
 * Inicio de jornada del promotor. Solo presenta datos que la app ya tiene
 * (marcaciones, ventas y pendientes del dispositivo) y abre los formularios
 * existentes; no guarda nada por su cuenta.
 */
function PromoterHome({
  user,
  now,
  marketName,
  clientName,
  jornada,
  todaySales,
  recentSales,
  pendingCount,
  syncBusy,
  syncMessage,
  noCanjeZone,
  onSync,
  onNewSale,
  onAttendance,
  onHistory,
}: {
  user: AppUser;
  now: Date;
  marketName: string;
  clientName: string;
  jornada?: Attendance;
  todaySales: Sale[];
  recentSales: Sale[];
  pendingCount: number;
  syncBusy: boolean;
  syncMessage: string;
  noCanjeZone: string;
  onSync: () => void;
  onNewSale: () => void;
  onAttendance: () => void;
  onHistory: () => void;
}) {
  const inJornada = jornada?.type === "ENTRADA";
  const todayAmount = todaySales.reduce((total, sale) => total + (Number(sale.amountSoles) || 0), 0);
  const todayCanjes = todaySales.filter((sale) => effectiveSaleBonus(sale)).length;
  const rawFirstName = (user.name || "").trim().split(/\s+/)[0] || "";
  const firstName = rawFirstName
    ? rawFirstName.charAt(0).toUpperCase() + rawFirstName.slice(1).toLowerCase()
    : user.name;
  return (
    <div className="ph" data-testid="promoter-home">
      <header className="ph-greeting">
        <div>
          <span className="ph-eyebrow">CAMPAÑA 2026</span>
          <h1>Hola, {firstName}</h1>
          <p>{limaLongDate(now)}</p>
        </div>
        <span className={`ph-net ${navigator.onLine ? "on" : "off"}`} role="status">
          {navigator.onLine ? <Check /> : <WifiOff />}
          {navigator.onLine ? "En línea" : "Sin señal"}
        </span>
      </header>

      <section className={`ph-shift ${inJornada ? "active" : ""}`} aria-label="Estado de la jornada">
        <div className="ph-shift-top">
          <span className="ph-shift-state">
            <span className="ph-dot" aria-hidden="true" />
            {inJornada ? "EN JORNADA" : jornada?.type === "SALIDA" ? "JORNADA CERRADA" : "SIN ENTRADA"}
          </span>
          {inJornada && jornada && <span className="ph-shift-time">{elapsedLabel(jornada.date, now)}</span>}
        </div>
        <strong className="ph-shift-place">{marketName}</strong>
        <span className="ph-shift-detail">
          {clientName}
          {jornada
            ? ` · ${jornada.type === "ENTRADA" ? "Entrada" : "Salida"} ${limaTime(jornada.date)}`
            : " · Aún no marcas tu entrada"}
        </span>
        <button type="button" className="ph-shift-btn" onClick={onAttendance} data-testid="button-home-attendance">
          {inJornada ? <LogOut /> : <Clock3 />}
          {inJornada ? "Marcar salida" : "Marcar entrada"}
        </button>
      </section>

      <button type="button" className="ph-sell" onClick={onNewSale} data-testid="button-home-new-sale">
        <Plus /> Registrar venta
      </button>
      {noCanjeZone && (
        <p className="ph-zone">
          <MapPin /> {noCanjeZone}: tus ventas aquí no llevan canje.
        </p>
      )}

      <div className="ph-stats">
        <div>
          <span>Ventas hoy</span>
          <strong data-testid="home-sales-today">{todaySales.length}</strong>
        </div>
        <div>
          <span>Monto</span>
          <strong>{formatSoles(todayAmount)}</strong>
        </div>
        <div>
          <span>Con canje</span>
          <strong>{todayCanjes}</strong>
        </div>
      </div>

      {pendingCount > 0 || syncMessage ? (
        <section className={`ph-pending ${pendingCount ? "" : "done"}`} aria-live="polite">
          <RefreshCw />
          <div>
            <strong>
              {pendingCount
                ? `${pendingCount} registro${pendingCount === 1 ? "" : "s"} por enviar`
                : "Todo enviado"}
            </strong>
            <span>{syncMessage || "Se envían solos al volver la señal."}</span>
          </div>
          {pendingCount > 0 && (
            <button type="button" onClick={onSync} disabled={syncBusy} data-testid="button-home-sync">
              {syncBusy ? "Enviando..." : "Enviar ahora"}
            </button>
          )}
        </section>
      ) : null}

      <section className="ph-recent" aria-label="Últimas ventas">
        <div className="ph-recent-head">
          <h2>Últimas ventas</h2>
          <button type="button" className="ph-link" onClick={onHistory}>
            Ver todas
          </button>
        </div>
        {recentSales.length ? (
          <ul>
            {recentSales.map((sale) => {
              const bonus = effectiveSaleBonus(sale);
              const sent = sale.status === "SINCRONIZADA";
              return (
                <li key={sale.id}>
                  <div>
                    <strong>{saleSummaryLabel(sale)}</strong>
                    <span>
                      {limaTime(sale.date)} · {bonus || (sale.punoWithoutCanje ? "Zona sin canje" : sale.canjeProgram === "SIN_CANJE" ? "Venta sin canjes" : "Sin canje")}
                    </span>
                  </div>
                  <div className="ph-recent-right">
                    <strong>{formatSoles(Number(sale.amountSoles) || 0)}</strong>
                    <span className={`ph-chip ${sent ? "ok" : "warn"}`}>{sent ? "Enviada" : readSyncRejections()[sale.id] ? "Rechazada" : "Por enviar"}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="ph-empty">Todavía no registras ventas hoy.</p>
        )}
      </section>
    </div>
  );
}
function attendanceDay(date: string | Date = new Date()) {
  const parsed = new Date(date);
  if (!Number.isFinite(parsed.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(parsed);
}

function PromoterApp({
  administrative,
  user,
  markets,
  clients,
  assignments,
  productPrices,
  sales,
  setSales,
  attendance,
  setAttendance,
  inventory,
  setInventory,
  movements,
  setMovements,
  notify,
  onSessionSelection,
  onUpdateUser,
  onLogout,
  enqueueEvidencePhoto,
}: {
  administrative?: {
    marketId: string;
    clientId: string;
    date: string;
    close: () => void;
    save: (sale: Sale) => Promise<void>;
  };
  user: AppUser;
  markets: Market[];
  clients: Client[];
  assignments: PromoterAssignment[];
  productPrices: ProductPrice[];
  sales: Sale[];
  setSales: (value: Sale[]) => void;
  attendance: Attendance[];
  setAttendance: (value: Attendance[]) => void;
  inventory: MarketInventory[];
  setInventory: (value: MarketInventory[]) => void;
  movements: InventoryMovement[];
  setMovements: (value: InventoryMovement[]) => void;
  notify: (message: string, error?: boolean) => void;
  onSessionSelection: (selection: {
    marketId: string;
    clientId: string;
  }) => void;
  onUpdateUser: (user: AppUser) => void;
  onLogout: () => void;
  enqueueEvidencePhoto: (
    file: File,
    entityType: PendingPhotoUpload["entityType"],
    entityId: string,
    field: PendingPhotoUpload["field"],
    context: PhotoUploadContext,
  ) => void;
}) {
  // Reloj de la jornada: se muestra por minutos, así que se actualiza al cambiar el minuto
  // (antes cada segundo, lo que redibujaba toda la app del promotor 60 veces por minuto).
  const [attendanceClock, setAttendanceClock] = useState(() => new Date());
  useEffect(() => {
    let interval: number | undefined;
    const refresh = () => setAttendanceClock(new Date());
    const first = window.setTimeout(() => {
      refresh();
      interval = window.setInterval(refresh, 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(first);
      if (interval) window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const [savingAdminSale, setSavingAdminSale] = useState(false);
  const adminSaleId = useRef(
    `VTA-${new Date().getFullYear()}-${appRandomId()}`,
  );
  // Stock del almacén: antes se descargaba una sola vez al abrir la pantalla, así que un celular que
  // pasaba días con el app abierto validaba los canjes contra un stock viejo (ej. bateas ya agotadas).
  // Ahora se refresca cada minuto, al volver al app o a la red, y justo antes de guardar una venta con canje.
  // Si no hay red se conserva la última copia buena (antes se vaciaba).
  const reloadWarehouses = useRef<() => Promise<Warehouse[] | null>>(async () => null);
  useEffect(() => {
    let cancelled = false;
    if (LOCAL_WAREHOUSE_DEMO) {
      setWarehouses(readStore<Warehouse[]>("bt-demo-warehouses", []));
      return () => {
        cancelled = true;
      };
    }
    const load = async (): Promise<Warehouse[] | null> => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 10_000);
      try {
        const response = await fetch("/api/app-storage/warehouses", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("No se pudo consultar almacenes");
        const payload = await response.json();
        const loadedWarehouses: Warehouse[] = Array.isArray(payload)
          ? payload
          : Array.isArray(payload?.warehouses)
            ? payload.warehouses
            : [];
        if (!cancelled) {
          setWarehouses(loadedWarehouses);
          writeStore("bt-warehouses-cache", loadedWarehouses);
        }
        return loadedWarehouses;
      } catch {
        if (!cancelled) setWarehouses((current) => (current.length ? current : readStore<Warehouse[]>("bt-warehouses-cache", [])));
        return null;
      } finally {
        window.clearTimeout(timer);
      }
    };
    reloadWarehouses.current = load;
    void load();
    const interval = window.setInterval(() => void load(), 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("online", onVisible);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const syncRejections = useSyncRejections();
  // Solo para ventas que el servidor rechazó (HTTP 409): la transacción se revirtió, así que no
  // existen en PostgreSQL y descartarlas no deja nada a medias.
  const discardRejectedSale = (sale: Sale) => {
    const rejection = readSyncRejections()[sale.id];
    if (sale.status === "SINCRONIZADA" || !rejection) return;
    if (!window.confirm(`¿Descartar la venta ${sale.id}? El servidor la rechazó (${rejection.message}). Esta acción no se puede deshacer.`)) return;
    const next = readStore<Sale[]>("bt-sales", sales).filter((entry) => entry.id !== sale.id);
    setSales(next);
    writeStore("bt-sales", next);
    setSyncRejection(sale.id, null);
    notify("Venta descartada. Regístrala de nuevo con el canje disponible.");
  };
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/app-storage/redemption-rules")
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok)
          throw new Error(payload.message || "No se pudieron cargar las Escalas de Canje.");
        if (!cancelled) {
          setRedemptionRules(Array.isArray(payload.rules) ? payload.rules : []);
          setRedemptionRulesLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRedemptionRules([]);
          setRedemptionRulesLoaded(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const promoterAssignment = assignments.find((assignment) =>
    assignmentMatchesUser(assignment, user),
  );
  const assignedMarketIds = promoterAssignment
    ? promoterAssignment.marketIds
    : user.marketId
      ? [user.marketId]
      : [];
  const selectableMarkets = markets.filter(
    (market) =>
      (administrative ? market.status === "ACTIVO" || market.id === administrative.marketId : assignedMarketIds.includes(market.id)),
  );
  const [selectedMarketId, setSelectedMarketId] = useState(
    administrative?.marketId || "",
  );
  const [selectedClientId, setSelectedClientId] = useState(
    administrative?.clientId || "",
  );
  // La jornada abre en Inicio; Marcaciones y Ventas mantienen sus pantallas.
  const [module, setModule] = useState<PromoterModule>("INICIO");
  const [manualSyncBusy, setManualSyncBusy] = useState(false);
  const [manualSyncMessage, setManualSyncMessage] = useState("");
  const manualSyncTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (manualSyncTimer.current !== null) window.clearTimeout(manualSyncTimer.current);
  }, []);
  useEffect(() => {
    const completed = (event: Event) => {
      const detail = (event as CustomEvent<{ message: string }>).detail;
      if (manualSyncTimer.current !== null) window.clearTimeout(manualSyncTimer.current);
      manualSyncTimer.current = null;
      setManualSyncBusy(false);
      setManualSyncMessage(detail?.message || "Sincronización finalizada.");
    };
    window.addEventListener("bt-manual-sync-complete", completed);
    return () => window.removeEventListener("bt-manual-sync-complete", completed);
  }, []);
  const requestManualSync = () => {
    if (manualSyncBusy) return;
    if (!navigator.onLine) {
      setManualSyncMessage("Sin conexión. Los registros pendientes se conservarán.");
      return;
    }
    setManualSyncBusy(true);
    setManualSyncMessage("Sincronizando con PostgreSQL...");
    manualSyncTimer.current = window.setTimeout(() => {
      setManualSyncBusy(false);
      setManualSyncMessage("La sincronización está tardando demasiado. Conservamos los pendientes; vuelve a intentar sin duplicar registros.");
      manualSyncTimer.current = null;
    }, 45_000);
    window.dispatchEvent(new Event("bt-manual-sync-request"));
  };

  const [view, setView] = useState<"LISTA" | "NUEVA">("LISTA");
  const available = clients.filter(
    (client) =>
      client.marketId === selectedMarketId &&
      (promoterAssignment ? promoterAssignment.clientIds.includes(client.id) : client.status === "ACTIVO" || client.id === user.clientId || client.id === administrative?.clientId),
  );
  const selectedMarket = selectableMarkets.find(
    (market) => market.id === selectedMarketId,
  );
  const [clientId, setClientId] = useState("");
  const [finalClientName, setFinalClientName] = useState("");
  const [mode, setMode] = useState<"UNIDADES" | "PLANCHAS">("UNIDADES");
  const [sku, setSku] = useState(products[0].sku);
  const [unitQtyInput, setUnitQtyInput] = useState("1");
  const [unitPriceSoles, setUnitPriceSoles] = useState("");
  const [presentation, setPresentation] = useState<"CAJA" | "LATA" | "BOLSA">("BOLSA");
  const [planchasInput, setPlanchasInput] = useState("1");
  const [planchaType, setPlanchaType] = useState<"FLAT" | "MIX">("FLAT");
  const [planchaLines, setPlanchaLines] = useState<PlanchaLine[]>([newPlanchaLine()]);
  const [selectedBonusProductId, setSelectedBonusProductId] = useState<
    CanjeProductId | ""
  >("");
  const [redemptionCount, setRedemptionCount] = useState(1);
  const [planchaAccessory, setPlanchaAccessory] = useState<"MANDIL" | "BATEA" | "NINGUNO">("NINGUNO");
  const [planchaMultiplier, setPlanchaMultiplier] = useState(1);
  const [canjeProgram, setCanjeProgram] = useState<CanjeProgram>(
    () => sortedPrograms(canjePrograms()).find((program) => program.status === "ACTIVO" && !program.noCanje)?.id || DEFAULT_PROGRAM_ID,
  );
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [redemptionRules, setRedemptionRules] = useState<RedemptionRule[]>([]);
  const [redemptionRulesLoaded, setRedemptionRulesLoaded] = useState(false);
  const [comment, setComment] = useState("");
  const [receipt, setReceipt] = useState<File | null>(null);
  const [exchange, setExchange] = useState<File | null>(null);
  const [receiptUrl, setReceiptUrl] = useState("");
  const [exchangeUrl, setExchangeUrl] = useState("");
  const [receiptUploading, setReceiptUploading] = useState(false);
  const [exchangeUploading, setExchangeUploading] = useState(false);
  const [markClientId, setMarkClientId] = useState("");
  const [markType, setMarkType] = useState<"ENTRADA" | "SALIDA">("ENTRADA");
  const [markPhoto, setMarkPhoto] = useState<File | null>(null);
  const [markPhotoUrl, setMarkPhotoUrl] = useState("");
  const [markPhotoUploading, setMarkPhotoUploading] = useState(false);
  const [attendanceSaving, setAttendanceSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [modeFilter, setModeFilter] = useState<
    "TODO" | "UNIDADES" | "PLANCHAS"
  >("TODO");
  const priceBySku = useMemo(
    () => Object.fromEntries(productPrices.map((price) => [price.sku, price])),
    [productPrices],
  );
  const availableProducts = useMemo(
    () =>
      normalizedProducts(productPrices).filter(
        (product) => product.status === "ACTIVO",
      ),
    [productPrices],
  );
  const saleCatalogProducts = useMemo(() => {
    const configured = availableProducts.map((product) => ({
      sku: product.sku,
      label: product.product,
      brand: product.brand,
      weightKg: Number(product.weightKg) || 0,
      presentation: product.presentation || ("BOLSA" as const),
      unitsPerPlancha: Math.max(
        1,
        Math.floor(Number(product.unitsPerPlancha) || PLANCHA_UNITS_BY_SKU[product.sku] || 6),
      ),
      saleModes: product.saleModes || (["UNIDADES"] as SaleMode[]),
    }));
    return configured.length
      ? configured
      : UNIT_SALE_PRODUCTS.map((product) => ({
          ...product,
          presentation: "BOLSA" as const,
          unitsPerPlancha: PLANCHA_UNITS_BY_SKU[product.sku] || 6,
          saleModes: ["UNIDADES", "PLANCHAS"] as SaleMode[],
        }));
  }, [availableProducts]);
  const productSalesRank = useMemo(() => {
    const unitsBySku: Record<string, number> = {};
    sales.forEach((sale) => {
      if (sale.planchaLines?.length) {
        sale.planchaLines.forEach((line) => {
          unitsBySku[line.sku] = (unitsBySku[line.sku] || 0) + Math.max(0, Number(line.units) || 0);
        });
        return;
      }
      const saleSkus = Object.keys(sale.unitPrices || {});
      if (saleSkus.length === 1) {
        unitsBySku[saleSkus[0]] =
          (unitsBySku[saleSkus[0]] || 0) + Math.max(0, Number(sale.units) || 0);
      }
    });
    return unitsBySku;
  }, [sales]);
  const productPriority = (product: (typeof saleCatalogProducts)[number]) => {
    const brand = (product.brand || "").toUpperCase();
    return brand.includes("TODINNO") || brand.includes("TODDINO") || brand.includes("TODINO")
      ? 0
      : brand.includes("COSTA")
        ? 1
        : 2;
  };
  const sortSaleProducts = (
    productsToSort: typeof saleCatalogProducts,
  ) =>
    [...productsToSort].sort((a, b) => {
      const salesDifference = (productSalesRank[b.sku] || 0) - (productSalesRank[a.sku] || 0);
      if (salesDifference) return salesDifference;
      const priorityDifference = productPriority(a) - productPriority(b);
      if (priorityDifference) return priorityDifference;
      return a.label.localeCompare(b.label, "es");
    });
  const unitProducts = sortSaleProducts(
    saleCatalogProducts.filter((product) => product.saleModes.includes("UNIDADES")),
  );
  const planchaProductsCatalog = sortSaleProducts(
    saleCatalogProducts.filter((product) => product.saleModes.includes("PLANCHAS")),
  );
  const unitsPerPlanchaBySku = Object.fromEntries(
    saleCatalogProducts.map((product) => [product.sku, product.unitsPerPlancha]),
  );
  useEffect(() => {
    const price = priceBySku[sku]?.unitPrice;
    setUnitPriceSoles(price ? String(price) : "");
  }, [sku, priceBySku]);
  useEffect(() => {
    if (!unitProducts.some((product) => product.sku === sku) && unitProducts[0])
      setSku(unitProducts[0].sku);
  }, [productPrices, sku]);
  useEffect(() => {
    if (!planchaProductsCatalog.length) return;
    setPlanchaLines((current) =>
      current.map((line, index) => {
        const configuredProduct =
          planchaProductsCatalog.find((product) => product.sku === line.sku) ||
          planchaProductsCatalog[Math.min(index, planchaProductsCatalog.length - 1)];
        if (!configuredProduct) return line;
        return {
          ...line,
          sku: configuredProduct.sku,
          presentation: configuredProduct.presentation,
          units: configuredProduct.sku === line.sku ? line.units : "",
        };
      }),
    );
  }, [productPrices, productSalesRank]);
  useEffect(() => {
    setClientId(selectedClientId);
    setMarkClientId(selectedClientId);
    onSessionSelection({
      marketId: selectedMarketId,
      clientId: selectedClientId,
    });
  }, [selectedMarketId, selectedClientId]);
  const unitQty = Number(unitQtyInput) || 0;
  const requestedFlatPlanchas = Number(planchasInput) || 0;
  const selectedProduct =
    unitProducts.find((product) => product.sku === sku) ||
    unitProducts[0] ||
    saleCatalogProducts[0];
  useEffect(() => {
    if (selectedProduct?.presentation && presentation !== selectedProduct.presentation) {
      setPresentation(selectedProduct.presentation);
    }
  }, [selectedProduct?.sku, selectedProduct?.presentation, presentation]);
  useEffect(() => {
    if (planchaType !== "FLAT" || !planchaLines[0]) return;
    const expected = requestedFlatPlanchas * (unitsPerPlanchaBySku[planchaLines[0].sku] || 6);
    if (planchaLines[0].units !== String(expected)) {
      setPlanchaLines((current) =>
        current.map((line, index) => index === 0 ? { ...line, units: String(expected) } : line),
      );
    }
  }, [planchaType, requestedFlatPlanchas, planchaLines[0]?.sku]);
  const normalizedPlanchaLines = planchaLines.map((line) => {
    const product = saleCatalogProducts.find((item) => item.sku === line.sku) || saleCatalogProducts[0];
    return {
      ...line,
      product,
      units: Math.max(0, Math.trunc(Number(line.units) || 0)),
      unitPrice: parseSoles(line.unitPrice || ""),
    };
  });
  const totalMix = normalizedPlanchaLines.reduce((sum, line) => sum + line.units, 0);
  const planchaEquivalents = normalizedPlanchaLines.map((line) => ({
    ...line,
    planchas: line.units / (unitsPerPlanchaBySku[line.sku] || 6),
  }));
  const calculatedPlanchas =
    planchaType === "FLAT"
      ? requestedFlatPlanchas
      : planchaEquivalents.reduce((sum, line) => sum + line.planchas, 0);
  const planchas =
    mode === "PLANCHAS" && Number.isFinite(calculatedPlanchas)
      ? calculatedPlanchas
      : 0;
  const miniEligibleUnits = normalizedPlanchaLines.reduce(
    (sum, line) =>
      sum + (isMiniHalfPlanchaProduct(line.sku, line.product?.label) ? line.units : 0),
    0,
  );
  const miniOnlyPlancha =
    normalizedPlanchaLines.length > 0 &&
    normalizedPlanchaLines.every((line) =>
      isMiniHalfPlanchaProduct(line.sku, line.product?.label),
    );
  const miniHalfPlanchaCanje =
    mode === "PLANCHAS" && miniOnlyPlancha && miniEligibleUnits === 24;

  const total = mode === "UNIDADES" ? unitQty : totalMix;
  const unitPrice = parseSoles(unitPriceSoles);
  const saleAmount =
    mode === "UNIDADES"
      ? unitQty * unitPrice
      : normalizedPlanchaLines.reduce(
          (sum, line) => sum + line.units * (line.unitPrice || 0),
          0,
        );
  const orderWeightKg =
    mode === "UNIDADES"
      ? unitQty * selectedProduct.weightKg
      : normalizedPlanchaLines.reduce(
          (sum, line) => sum + line.units * line.product.weightKg,
          0,
        );
  const weightPerPlanchaKg =
    mode === "PLANCHAS" && planchas > 0 ? orderWeightKg / planchas : 0;
  const pricesValid =
    administrative
      ? true
      : mode === "UNIDADES"
        ? unitPrice > 0
        : normalizedPlanchaLines.length > 0 &&
          normalizedPlanchaLines.every((line) => line.units > 0 && line.unitPrice > 0);
  const selectedWarehouse = warehouses.find(
    (warehouse) =>
      warehouse.id === selectedMarket?.warehouseId ||
      warehouse.marketIds?.includes(selectedMarketId),
  );
  // Canjes de ventas de este celular que el servidor todavía no descontó (pendientes y no rechazadas).
  const pendingRedemptionsFor = (warehouse: Warehouse | undefined, excludeSaleId?: string) => {
    const used = {} as RedemptionStock;
    // El registro administrativo va directo al servidor: no tiene cola local que descontar.
    if (!warehouse || administrative) return used;
    for (const sale of sales) {
      if (sale.status === "SINCRONIZADA" || syncRejections[sale.id] || sale.id === excludeSaleId) continue;
      const saleMarket = markets.find((market) => market.id === sale.marketId);
      const sameWarehouse = saleMarket?.warehouseId
        ? saleMarket.warehouseId === warehouse.id
        : Boolean(warehouse.marketIds?.includes(sale.marketId));
      if (!sameWarehouse) continue;
      for (const item of redemptionItems)
        used[item.id] = (used[item.id] || 0) + Math.max(0, Math.floor(Number(sale.redemptionItems?.[item.id]) || 0));
    }
    return used;
  };
  const availableRedemptionStock = (warehouse: Warehouse | undefined, excludeSaleId?: string) => {
    const pending = pendingRedemptionsFor(warehouse, excludeSaleId);
    return redemptionItems.reduce(
      (result, item) => ({
        ...result,
        [item.id]: Math.max(0, (Number(warehouse?.stock?.[item.id]) || 0) - (pending[item.id] || 0)),
      }),
      {} as RedemptionStock,
    );
  };
  const warehouseRedemptionStock = availableRedemptionStock(selectedWarehouse);
  const warehouseTastingStock = {
    PANETON_900G: Math.max(0, Number(selectedWarehouse?.stock?.PANETON_900G) || 0),
    PANETON_85G: Math.max(0, Number(selectedWarehouse?.stock?.PANETON_85G) || 0),
  };
  const redemptionTotal = sumRedemptionStock(warehouseRedemptionStock);
  const saleClient = clients.find((client) => client.id === clientId);
  const saleNoCanjeZone = noCanjeZoneOf(selectedMarket, saleClient);
  const saleNoCanjeTitle = noCanjeZoneTitle(saleNoCanjeZone, saleClient?.name);
  const punoWithoutCanje = Boolean(saleNoCanjeZone);
  // Venta por unidad de un mini (Todinnito 85 g, Minions 80 g, Jurassic 80 g): sin canje.
  const unitProductWithoutCanje =
    mode === "UNIDADES" &&
    Boolean(selectedProduct) &&
    !unitProductAllowsCanje(selectedProduct?.sku, selectedProduct?.label);
  // Minis por planchas: canje solo en 1/2 plancha y 1 plancha; desde 2 planchas, sin canje.
  // Planchas solo de minis desde 1 plancha: 4 Avenas fijas.
  const miniPlanchaCanje = mode === "PLANCHAS" && miniOnlyPlancha && planchas >= 1;
  // Sin canje por zona (Juliaca/Puno/cliente) o por producto (mini por unidad).
  const forcedWithoutCanje = punoWithoutCanje || unitProductWithoutCanje;
  // "Venta sin canjes" elegida por la promotora: solo se registra la venta del Panetón.
  const sinCanjeChosen = !forcedWithoutCanje && canjeProgram === "SIN_CANJE";
  const saleWithoutCanje = forcedWithoutCanje || sinCanjeChosen;
  const saleDate = administrative
    ? new Date(administrative.date + "-05:00")
    : new Date();
  // Dinámica que se aplica (módulo Dinámicas): la elegida si está disponible en esta zona y fecha;
  // si no, su respaldo (ej. Nueva antes del 25/11 → Antigua; Tacna < 4 planchas → Antigua; Leche fuera de Cusco → Tradicional).
  const programContext = { date: saleDate, warehouse: selectedWarehouse, market: selectedMarket, mode, planchas };
  const programResolution = resolveEffectiveProgram(canjePrograms(), canjeProgram, programContext);
  const effectiveProgramDef = forcedWithoutCanje ? programById(DEFAULT_PROGRAM_ID) : programResolution.program;
  const effectiveCanjeProgram: CanjeProgram = forcedWithoutCanje
    ? DEFAULT_PROGRAM_ID
    : sinCanjeChosen
      ? NO_CANJE_PROGRAM_ID
      : effectiveProgramDef?.id || DEFAULT_PROGRAM_ID;
  // Aviso cuando la dinámica elegida no aplica por mínimo de planchas en la zona (ej. Tacna).
  const chosenProgramDef = programById(canjeProgram);
  const minimumAvailability = chosenProgramDef && !saleWithoutCanje ? programAvailability(chosenProgramDef, programContext) : null;
  const minimumNotice = minimumAvailability && !minimumAvailability.ok && minimumAvailability.reason === "MINIMO" ? minimumAvailability.message : null;
  const canjeGroups = canjeProgramGroups({ date: saleDate, warehouse: selectedWarehouse, market: selectedMarket });
  const canjeGroup = programById(effectiveCanjeProgram)?.groupId || effectiveCanjeProgram;
  const effectiveConfig = programConfigOf(effectiveCanjeProgram);
  // Dinámicas que dan canje por cada unidad (ej. Excepcional: 1 Spaghetti por unidad): un solo canje.
  const perUnitCanjeProgram = effectiveConfig.units.length === 1 && effectiveConfig.units[0].perUnit;
  const legacyTradicionalCanje = effectiveCanjeProgram === DEFAULT_PROGRAM_ID;
  const accessoryOptions = effectiveConfig.accessories.options;
  const availablePlanchaAccessories: ("MANDIL" | "BATEA" | "NINGUNO")[] =
    planchas >= 10 && !miniOnlyPlancha && accessoryOptions.length ? [...accessoryOptions, "NINGUNO"] : ["NINGUNO"];
  useEffect(() => {
    if (planchas < 10) {
      setPlanchaAccessory("NINGUNO");
      return;
    }
    const month = saleDate.getMonth() + 1;
    const preferred =
      !accessoryOptions.length
        ? "NINGUNO"
        : (month === 9 || month === 10) && availablePlanchaAccessories.includes("MANDIL")
        ? "MANDIL"
        : month === 11 && availablePlanchaAccessories.includes("BATEA")
          ? "BATEA"
          : "NINGUNO";
    setPlanchaAccessory(preferred);
  }, [
    selectedWarehouse?.id,
    planchas >= 10,
    saleDate.getMonth(),
    accessoryOptions.join(","),
  ]);
  const effectivePlanchaAccessory = availablePlanchaAccessories.includes(planchaAccessory)
    ? planchaAccessory
    : availablePlanchaAccessories[0];
  useEffect(() => {
    if (planchas < 80 && planchaMultiplier !== 1) setPlanchaMultiplier(1);
  }, [planchas, planchaMultiplier]);

  // Dinámicas solo para panetones grandes (ej. Leche: Todinno / Costa / Pasqualino > 800 g): con minis o unidades no hay canje.
  const lecheBlockedByMinis =
    Boolean(programById(effectiveCanjeProgram)?.onlyLargePanetones) &&
    (mode !== "PLANCHAS" || normalizedPlanchaLines.some((line) => MINI_HALF_PLANCHA_SKUS.has(canonicalMiniSku(line.sku, line.product?.label))));
  const masterRuleMatch =
    !saleWithoutCanje && redemptionRulesLoaded && !lecheBlockedByMinis
      ? resolveRedemptionRule(
          redemptionRules.filter((rule) => redemptionRuleProgram(rule) === effectiveCanjeProgram),
          {
          mode,
          units: total,
          planchas,
          skus:
            mode === "UNIDADES"
              ? [selectedProduct?.sku].filter(
                  (value): value is string => Boolean(value),
                )
              : normalizedPlanchaLines.map((line) => canonicalMiniSku(line.sku, line.product?.label)),
          accessory:
            mode === "PLANCHAS" ? effectivePlanchaAccessory : "NINGUNO",
          date: saleDate,
          multiplier: programById(effectiveCanjeProgram)?.multiplier === false ? 1 : planchaMultiplier,
        })
      : null;

  const bonusProducts =
    saleWithoutCanje || redemptionRulesLoaded || !legacyTradicionalCanje
      ? []
      : bonusProductsFor(
          mode,
          total,
          planchas,
          warehouseRedemptionStock,
          saleDate,
        );
  const selectedBonusProduct =
    bonusProducts.find((product) => product.id === selectedBonusProductId) ||
    bonusProducts[0];
  const automaticUnitCanjeCount =
    mode === "UNIDADES" && unitQty >= 1 && unitQty <= 2
      ? unitQty
      : mode === "UNIDADES" && unitQty >= 3 && unitQty <= 5
        ? 1
        : 0;
  const canjeCount = lecheBlockedByMinis
    ? 0
    : perUnitCanjeProgram
    ? 1
    : !legacyTradicionalCanje && !masterRuleMatch
    ? mode === "UNIDADES"
      ? automaticUnitCanjeCount
      : 1
    : masterRuleMatch
    ? mode === "UNIDADES"
      ? masterRuleMatch.appliedFactor
      : 1
    : mode === "UNIDADES"
      ? (selectedBonusProduct ? automaticUnitCanjeCount : 0)
      : (planchas >= 1 || miniHalfPlanchaCanje)
        ? 1
        : 0;
  const legacyPlanchaRequirements = miniHalfPlanchaCanje
    ? ({ AVENA: 2 } as Partial<RedemptionStock>)
    : miniPlanchaCanje
      ? ({ AVENA: MINI_PLANCHA_AVENAS } as Partial<RedemptionStock>)
      : planchaCanjeRequirements(
        planchas,
        saleDate,
        effectivePlanchaAccessory,
        planchaMultiplier,
      );
  const requiredRedemptions =
    saleWithoutCanje || lecheBlockedByMinis
      ? ({} as Partial<RedemptionStock>)
      : miniHalfPlanchaCanje
        ? ({ ...effectiveConfig.minis.half } as Partial<RedemptionStock>)
        : miniPlanchaCanje
          ? ({ ...effectiveConfig.minis.full } as Partial<RedemptionStock>)
          : masterRuleMatch
            ? masterRuleMatch.items
            : redemptionRulesLoaded
              ? ({} as Partial<RedemptionStock>)
              : mode === "UNIDADES" && legacyTradicionalCanje
                ? multiplyRedemptionRequirements(selectedBonusProduct?.components || {}, canjeCount)
                : programFallbackCanje(effectiveCanjeProgram, {
                    mode,
                    units: total,
                    planchas,
                    miniOnly: miniOnlyPlancha,
                    accessory: effectivePlanchaAccessory,
                    multiplier: planchaMultiplier,
                  });
  // Minis: se envía la escala solo si da exactamente su canje (2 o 4 Avenas);
  // si no, va sin escala y el servidor valida la dinámica de minis.
  const saleRuleMatch =
    (miniHalfPlanchaCanje || miniPlanchaCanje) && !saleWithoutCanje
      ? masterRuleMatch &&
        redemptionItems.every(
          (item) => (Number(masterRuleMatch.items[item.id]) || 0) === (Number(requiredRedemptions[item.id]) || 0),
        )
        ? masterRuleMatch
        : null
      : masterRuleMatch;
  const bonus =
    requiredRedemptionEntries(requiredRedemptions).length
      ? canjeRequirementsLabel(requiredRedemptions)
      : selectedBonusProduct?.label;
  const hasCanje = Boolean(
    bonus || requiredRedemptionEntries(requiredRedemptions).length,
  );
  const stockForCanje = warehouseRedemptionStock;
  const redemptionsToConsume: Partial<RedemptionStock> =
    mode === "PLANCHAS"
      ? redemptionItems.reduce(
          (result, item) => {
            const theoretical = Math.max(
              0,
              Math.floor(Number(requiredRedemptions[item.id]) || 0),
            );
            // Solo el accesorio elegido (Mandil / Batea de la Tradicional antigua desde 10 planchas) se entrega
            // según stock. La Batea de las versiones Nuevas es parte del canje: si falta stock, no se puede guardar.
            const quantity =
              (item.id === "MANDIL" || item.id === "BATEA") && effectivePlanchaAccessory === item.id
                ? Math.min(theoretical, stockForCanje[item.id])
                : theoretical;
            return { ...result, [item.id]: quantity };
          },
          {} as RedemptionStock,
        )
      : requiredRedemptions;
  const missingRedemption = requiredRedemptionEntries(redemptionsToConsume).find(
    ([itemId, quantity]) => stockForCanje[itemId] < quantity,
  );
  // Versión Nueva sin Batea en el almacén: pasa sola a su versión Antigua (ej. Tradicional nueva → antigua).
  const bateaFallbackId =
    !saleWithoutCanje && missingRedemption && missingItemFallback(effectiveCanjeProgram, missingRedemption[0]);
  const [bateaFallbackNotice, setBateaFallbackNotice] = useState<{ from: string; to: string; item: string } | null>(null);
  useEffect(() => {
    if (!bateaFallbackId) return;
    setBateaFallbackNotice({ from: effectiveCanjeProgram, to: bateaFallbackId, item: canjeItemNames()[missingRedemption?.[0] || ""] || "ese producto" });
    setCanjeProgram(bateaFallbackId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bateaFallbackId]);
  const exceptionNeedsComment = false;
  const exchangeEvidenceRequired = Boolean(
    bonus || (mode === "PLANCHAS" && !saleWithoutCanje),
  );
  const validUnitQty =
    mode === "PLANCHAS" ||
    (Number.isInteger(unitQty) && unitQty >= 1 && unitQty <= 5);
  const validMix =
    mode === "UNIDADES" ||
    (planchaType === "FLAT"
      ? normalizedPlanchaLines.length === 1 &&
        normalizedPlanchaLines[0].units ===
          requestedFlatPlanchas * (unitsPerPlanchaBySku[normalizedPlanchaLines[0].sku] || 6) &&
        (requestedFlatPlanchas >= 1 ||
          (isMiniHalfPlanchaProduct(
            normalizedPlanchaLines[0].sku,
            normalizedPlanchaLines[0].product?.label,
          ) &&
            requestedFlatPlanchas === 0.5))
      : normalizedPlanchaLines.length >= 2 &&
        normalizedPlanchaLines.every((line) => line.units > 0) &&
        ((calculatedPlanchas >= 1 && Number.isInteger(calculatedPlanchas)) ||
          (miniOnlyPlancha && miniEligibleUnits === 24 && calculatedPlanchas === 0.5)));
  const saleFormValid = Boolean(
    clientId &&
    (!hasCanje || finalClientName.trim()) &&
    receipt &&
    pricesValid &&
    Number.isFinite(saleAmount) &&
    (administrative ? saleAmount >= 0 : saleAmount > 0) &&
    validUnitQty &&
    validMix &&
    (!exchangeEvidenceRequired ||
      (exchange && !missingRedemption && !exceptionNeedsComment)) &&
    true,
  );
  useEffect(() => {
    if (!receipt || !selectedMarket) {
      setReceiptUrl("");
      return;
    }
    let cancelled = false;
    setReceiptUploading(true);
    setReceiptUrl("");
    const saleClient = clients.find((client) => client.id === clientId);
    void uploadEvidenceFile(receipt, "sale", "receiptPhoto", {
      clientName:
        saleClient?.name || saleClient?.code || "CLIENTE NO IDENTIFICADO",
      marketName: selectedMarket.name,
      recordType: "VENTA",
    })
      .then((saved) => {
        if (!cancelled) setReceiptUrl(saved.url);
      })
      .catch((error) => {
        if (!cancelled)
          notify(
            error instanceof Error
              ? `No se pudo subir boleta: ${error.message}`
              : "No se pudo subir la boleta a DigitalOcean Spaces.",
            true,
          );
      })
      .finally(() => {
        if (!cancelled) setReceiptUploading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [receipt, selectedMarket?.id, clientId]);
  useEffect(() => {
    if (!exchange || !selectedMarket || !exchangeEvidenceRequired) {
      setExchangeUrl("");
      return;
    }
    let cancelled = false;
    setExchangeUploading(true);
    setExchangeUrl("");
    const saleClient = clients.find((client) => client.id === clientId);
    void uploadEvidenceFile(exchange, "sale", "exchangePhoto", {
      clientName:
        saleClient?.name || saleClient?.code || "CLIENTE NO IDENTIFICADO",
      marketName: selectedMarket.name,
      recordType: "VENTA",
    })
      .then((saved) => {
        if (!cancelled) setExchangeUrl(saved.url);
      })
      .catch((error) => {
        if (!cancelled)
          notify(
            error instanceof Error
              ? `No se pudo subir foto de canje: ${error.message}`
              : "No se pudo subir la foto de canje a DigitalOcean Spaces.",
            true,
          );
      })
      .finally(() => {
        if (!cancelled) setExchangeUploading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [exchange, selectedMarket?.id, clientId, exchangeEvidenceRequired]);
  useEffect(() => {
    if (!markPhoto || !selectedMarket) {
      setMarkPhotoUrl("");
      return;
    }
    let cancelled = false;
    setMarkPhotoUploading(true);
    setMarkPhotoUrl("");
    const attendanceClient = clients.find(
      (client) => client.id === markClientId,
    );
    void uploadEvidenceFile(markPhoto, "attendance", "photo", {
      clientName:
        attendanceClient?.name ||
        attendanceClient?.code ||
        "CLIENTE NO IDENTIFICADO",
      marketName: selectedMarket.name,
      recordType: `ASISTENCIA ${markType}`,
    })
      .then((saved) => {
        if (!cancelled) setMarkPhotoUrl(saved.url);
      })
      .catch((error) => {
        if (!cancelled)
          notify(
            error instanceof Error
              ? `No se pudo subir marcación: ${error.message}`
              : "No se pudo subir la foto de marcación a DigitalOcean Spaces.",
            true,
          );
      })
      .finally(() => {
        if (!cancelled) setMarkPhotoUploading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [markPhoto, selectedMarket?.id, markClientId, markType]);
  const samePromoter = (promoterId: string, promoterDni?: string) =>
    String(promoterId) === String(user.id) ||
    Boolean(promoterDni && String(promoterDni) === String(user.dni));
  const mineSales = sales.filter((sale) => samePromoter(sale.promoterId));
  const mineAttendance = attendance.filter(
    (item) => samePromoter(item.promoterId, item.promoterDni),
  );
  const today = attendanceDay(attendanceClock);
  const todayAttendance = mineAttendance.filter(
    (item) => attendanceDay(item.date) === today,
  );
  const todayAttendanceCount = (type: "ENTRADA" | "SALIDA") =>
    todayAttendance.filter((item) => item.type === type).length;
  const attendanceLimitReached = (type: "ENTRADA" | "SALIDA") =>
    todayAttendanceCount(type) >= MAX_DAILY_ATTENDANCE_BY_TYPE;
  const todayAttendanceFor = (id: string) =>
    mineAttendance.filter(
      (item) => item.clientId === id && attendanceDay(item.date) === today,
    );
  const latestAttendanceFor = (id: string) =>
    todayAttendanceFor(id).sort(
      (first, second) =>
        new Date(second.date).getTime() - new Date(first.date).getTime(),
    )[0];

  const latestAttendanceForMarket = (marketId: string) =>
    [...todayAttendance]
      .filter((item) => item.marketId === marketId)
      .sort(
        (first, second) =>
          new Date(second.date).getTime() - new Date(first.date).getTime(),
      )[0];

  const activeMarketEntry = latestAttendanceForMarket(selectedMarketId);
  const hasActiveMarketSession = Boolean(
    selectedMarketId && activeMarketEntry?.type === "ENTRADA",
  );

  useEffect(() => {
    if (!selectedMarketId) {
      setMarkType("ENTRADA");
      return;
    }
    setMarkType(hasActiveMarketSession ? "SALIDA" : "ENTRADA");
  }, [selectedMarketId, hasActiveMarketSession]);
  const isRotativePromoter = user.role === "PROMOTOR ROTATIVO";
  const latestAttendanceToday = [...todayAttendance].sort(
    (first, second) =>
      new Date(second.date).getTime() - new Date(first.date).getTime(),
  )[0];
  const hasRotativeActiveSession = Boolean(
    isRotativePromoter &&
      latestAttendanceToday?.type === "ENTRADA" &&
      latestAttendanceToday.marketId === selectedMarketId,
  );
  const exitedToday = (id: string) =>
    latestAttendanceFor(id)?.type === "SALIDA";
  const sellingClients = available.filter(
    (client) =>
      administrative ||
      (isRotativePromoter
        ? hasRotativeActiveSession
        : latestAttendanceFor(client.id)?.type === "ENTRADA" &&
          !exitedToday(client.id)),
  );
  const canSellForSelectedClient = Boolean(
    clientId &&
    (administrative ||
      (isRotativePromoter
        ? hasRotativeActiveSession
        : latestAttendanceFor(clientId)?.type === "ENTRADA" &&
          !exitedToday(clientId))),
  );
  const requiresTradeApproval =
    mode === "PLANCHAS" && (planchas >= 80 || planchaMultiplier > 1);
  const canConfirm = Boolean(
    !savingAdminSale &&
    (!administrative ||
      (Number.isFinite(Date.parse(administrative.date + "-05:00")) &&
        Date.parse(administrative.date + "-05:00") <= Date.now())) &&
    canSellForSelectedClient &&
    saleFormValid &&
    receiptUrl &&
    !receiptUploading &&
    (!exchangeEvidenceRequired || (exchangeUrl && !exchangeUploading)),
  );
  const filteredSales = mineSales.filter(
    (sale) =>
      (modeFilter === "TODO" || sale.mode === modeFilter) &&
      `${sale.id} ${sale.finalClientName || ""} ${clients.find((client) => client.id === sale.clientId)?.name || ""} ${sale.bonus || ""} ${sale.comment || ""}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const filteredAttendance = mineAttendance.filter((item) =>
    `${clients.find((client) => client.id === item.clientId)?.name || ""} ${item.type}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const saveSale = async () => {
    if (!selectedMarket) {
      notify("Selecciona un mercado válido antes de registrar la venta.", true);
      return;
    }
    if (mode === "PLANCHAS" && !selectedWarehouse) {
      notify("El mercado seleccionado no tiene un almacén asignado para descontar el canje.", true);
      return;
    }
    if (!canSellForSelectedClient) {
      notify(
        isRotativePromoter
          ? "Primero registra una Entrada activa para poder vender en tus clientes asignados."
          : exitedToday(clientId)
          ? "Registra una nueva entrada en este cliente para volver a vender."
          : "Debes registrar una entrada activa en este cliente antes de registrar una venta.",
        true,
      );
      return;
    }
    if (!administrative && !pricesValid) {
      notify(
        mode === "UNIDADES"
          ? "Ingresa un precio unitario mayor a S/ 0.00."
          : "Ingresa el precio unitario de cada marca utilizada.",
        true,
      );
      return;
    }
    if (hasCanje && !finalClientName.trim()) {
      notify(
        "Ingresa el Nombre Cliente Final. Es obligatorio cuando existe canje.",
        true,
      );
      return;
    }
    if (!canConfirm) {
      notify(
        exceptionNeedsComment
            ? "Para registrar 3 canjes, agrega el comentario de la excepción."
            : bonus && missingRedemption
              ? `Stock insuficiente de ${redemptionLabel(missingRedemption[0])} para este canje`
              : Number.isFinite(saleAmount) && (administrative ? saleAmount >= 0 : saleAmount > 0)
                ? "Completa venta y evidencias"
                : administrative
                  ? "Completa la información obligatoria de la venta."
                  : "Ingresa un precio unitario mayor a S/ 0.00",
        true,
      );
      return;
    }
    // Con red, confirmar contra el stock real del almacén antes de guardar: otro celular o una venta
    // anterior pudo agotar el canje desde la última actualización. Sin red se usa la copia local,
    // ya descontadas las ventas pendientes de este celular.
    const requiredNow = requiredRedemptionEntries(redemptionsToConsume);
    if (requiredNow.length && selectedWarehouse) {
      const fresh = await reloadWarehouses.current();
      const freshWarehouse = fresh?.find((warehouse) => warehouse.id === selectedWarehouse.id);
      if (freshWarehouse) {
        const available = availableRedemptionStock(freshWarehouse);
        const short = requiredNow.find(([itemId, quantity]) => available[itemId] < quantity);
        if (short) {
          notify(
            `Stock insuficiente de ${redemptionLabel(short[0])} en ${freshWarehouse.name}: quedan ${available[short[0]]}. Se actualizó el stock; revisa el canje antes de guardar.`,
            true,
          );
          return;
        }
      }
    }
    const id = administrative
      ? adminSaleId.current
      : `VTA-${new Date().getFullYear()}-${appRandomId()}`;
    const now = new Date().toISOString();
    const sale: Sale = {
      id,
      promoterId: user.id,
      promoterRole: user.role,
      promoterRoleLabel: user.roleLabel || user.role,
      clientId,
      finalClientName: hasCanje ? finalClientName.trim() : undefined,
      marketId: selectedMarketId,
      marketRegion: selectedMarket.region || selectedMarket.department,
      marketDepartment: selectedMarket.department,
      marketProvince: selectedMarket.province,
      marketDistrict: selectedMarket.district,
      mode,
      units: total,
      amountSoles: saleAmount,
      weightKg: orderWeightKg,
      unitPrices:
        mode === "UNIDADES"
          ? { [selectedProduct.sku]: unitPrice }
          : Object.fromEntries(normalizedPlanchaLines.map((line) => [line.sku, line.unitPrice])),
      presentation: mode === "UNIDADES" ? presentation : undefined,
      planchaType: mode === "PLANCHAS" ? planchaType : undefined,
      planchaLines:
        mode === "PLANCHAS"
          ? normalizedPlanchaLines.map((line) => ({
              sku: line.sku,
              product: line.product.label,
              units: line.units,
              unitPrice: line.unitPrice,
              presentation: line.presentation,
            }))
          : undefined,
      planchas: mode === "PLANCHAS" ? planchas : undefined,
      mix:
        mode === "PLANCHAS"
          ? Object.fromEntries(normalizedPlanchaLines.map((line) => [line.product.label, line.units]))
          : { [selectedProduct.brand]: unitQty },
      redemptionRuleId: saleRuleMatch?.rule.id,
      redemptionRuleCode: saleRuleMatch?.rule.code,
      redemptionRuleName: saleRuleMatch?.rule.name,
      redemptionRuleSnapshot: saleRuleMatch
        ? {
            code: saleRuleMatch.rule.code,
            name: saleRuleMatch.rule.name,
            items: saleRuleMatch.items,
            accessory: saleRuleMatch.rule.accessory,
            appliedFactor: saleRuleMatch.appliedFactor,
          }
        : undefined,
      bonus:
        mode === "PLANCHAS" && requiredRedemptionEntries(redemptionsToConsume).length
          ? canjeRequirementsLabel(redemptionsToConsume)
          : bonus,
      canjeProgram: effectiveCanjeProgram,
      redemptionCount: mode === "PLANCHAS" ? 1 : canjeCount,
      redemptionItems: hasCanje ? redemptionsToConsume : undefined,
      suggestedRedemptionItems:
        mode === "PLANCHAS" && hasCanje ? requiredRedemptions : undefined,
      planchaAccessory:
        mode === "PLANCHAS"
          ? saleWithoutCanje
            ? "NINGUNO"
            : effectivePlanchaAccessory
          : undefined,
      planchaMultiplier:
        mode === "PLANCHAS" ? (saleWithoutCanje || miniOnlyPlancha ? 1 : planchaMultiplier) : undefined,
      comment: comment.trim() || undefined,
      receiptPhoto: receiptUrl,
      exchangePhoto: exchangeEvidenceRequired ? exchangeUrl : undefined,
      date: administrative
        ? new Date(administrative.date + "-05:00").toISOString()
        : now,
      updatedAt: now,
      status: "PENDIENTE",
    };
    if (requiresTradeApproval) {
      try {
        if (LOCAL_WAREHOUSE_DEMO) {
          const current = readStore<TradeApproval[]>("bt-demo-trade-approvals", []);
          const approval: TradeApproval = {
            id: `TRADE-${appRandomId()}`,
            promoterId: user.id,
            clientId: sale.clientId,
            marketId: sale.marketId,
            status: "PENDIENTE",
            requestedAt: now,
            sale,
          };
          writeStore("bt-demo-trade-approvals", [approval, ...current]);
          setUnitPriceSoles(String(priceBySku[sku]?.unitPrice || ""));
          setPlanchaLines([newPlanchaLine()]);
          setPlanchaType("FLAT");
          setRedemptionCount(1);
          setPlanchaMultiplier(1);
          setComment("");
          setReceipt(null);
          setExchange(null);
          setReceiptUrl("");
          setExchangeUrl("");
          setView("LISTA");
          notify("Solicitud enviada a Aprobaciones Trade.");
          return;
        }
        const response = await fetch("/api/app-storage/trade-approvals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sale,
            promoterName: user.name,
          }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.message || "No se pudo solicitar la aprobación.");
        setUnitPriceSoles(String(priceBySku[sku]?.unitPrice || ""));
        setPlanchaLines([newPlanchaLine()]);
        setPlanchaType("FLAT");
        setRedemptionCount(1);
        setPlanchaMultiplier(1);
        setComment("");
        setReceipt(null);
        setExchange(null);
        setReceiptUrl("");
        setExchangeUrl("");
        setView("LISTA");
        notify("Solicitud enviada a Aprobaciones Trade. La venta se registrará únicamente cuando sea aprobada.");
      } catch (error) {
        notify(error instanceof Error ? error.message : "No se pudo enviar la solicitud Trade.", true);
      }
      return;
    }
    if (administrative) {
      if (savingAdminSale) return;
      setSavingAdminSale(true);
      try {
        await administrative.save(sale);
      } catch (error) {
        notify(
          error instanceof Error
            ? error.message
            : "No se pudo guardar la venta.",
          true,
        );
      } finally {
        setSavingAdminSale(false);
      }
      return;
    }
    const next = [sale, ...sales];
    setSales(next);
    writeStore("bt-sales", next);
    if (bonus && mode === "UNIDADES") {
      const currentMovements = readStore<InventoryMovement[]>(
        "bt-inventory-movements",
        [],
      );
      const canjeMovements = requiredRedemptionEntries(requiredRedemptions).map(
        ([itemId, quantity]) => ({
          id: `CAN-${id}-${itemId}`,
          marketId: selectedMarketId,
          kind: "CANJE" as const,
          itemId,
          quantity,
          actorId: user.id,
          actorName: user.name,
          promoterId: user.id,
          date: now,
          status: syncStatus(),
        }),
      );
      const nextMovements = [...canjeMovements, ...currentMovements];
      setMovements(nextMovements);
      writeStore("bt-inventory-movements", nextMovements);
    }
    setUnitPriceSoles(String(priceBySku[sku]?.unitPrice || ""));
    setPlanchaLines([newPlanchaLine()]);
    setPlanchaType("FLAT");
    setRedemptionCount(1);
    setPlanchaMultiplier(1);
    setComment("");
    setReceipt(null);
    setExchange(null);
    setReceiptUrl("");
    setExchangeUrl("");
    setView("LISTA");
    notify(
      bonus
        ? `${canjeCount} canje${canjeCount === 1 ? "" : "s"} registrado${canjeCount === 1 ? "" : "s"}. Stock actualizado.`
        : "Venta sin canje registrada",
    );
  };
  const finalizeAttendance = async (
    usage = { paneton900g: 0, paneton85g: 0, contacts: 0 },
  ) => {
    if (attendanceSaving) return;
    // La salida exige confirmación del servidor antes de cerrar sesión.
    // Sin conexión se conserva la sesión y no se crea una salida pendiente.
    if (markType === "SALIDA" && !navigator.onLine) {
      notify("Necesitas conexión a internet para confirmar la salida y cerrar sesión. Inténtalo nuevamente cuando recuperes conexión.", true);
      return;
    }
    setAttendanceSaving(true);
    try {
      const tasting900g = Math.max(0, Math.trunc(usage.paneton900g || 0));
      const tasting85g = Math.max(0, Math.trunc(usage.paneton85g || 0));
      const tastingUsed = tasting900g + tasting85g;
      const contacts = tasting900g * 80 + tasting85g * 10;
      if (tasting900g > 2 || tasting85g > 8) {
        notify("La degustación supera el máximo permitido por presentación.", true);
        return;
      }
      if (
        tasting900g > warehouseTastingStock.PANETON_900G ||
        tasting85g > warehouseTastingStock.PANETON_85G
      ) {
        notify(
          `Stock insuficiente en ${selectedWarehouse?.name || "el Almacén del Mercado"} para la degustación indicada.`,
          true,
        );
        return;
      }

      const now = new Date();
      const id = `MAR-${now.getFullYear()}-${appRandomId()}`;
      const type = markType;
      const attendanceClientId = markClientId;
      const item: Attendance = {
        id,
        promoterId: user.id,
        promoterDni: user.dni,
        promoterRole: user.role,
        promoterRoleLabel: user.roleLabel || user.role,
        clientId: attendanceClientId,
        marketId: selectedMarketId,
        type,
        photo: markPhotoUrl,
        date: now.toISOString(),
        status: syncStatus(),
      };

      let savedItem: Attendance = item;
      let confirmedOnline = false;
      let confirmedSnapshot: Partial<CloudSnapshot> | undefined;

      // Online: PostgreSQL confirma primero. No se agrega optimistamente al
      // estado local para evitar una marcación fantasma si el backend rechaza.
      if (navigator.onLine) {
        const response = await fetch(APP_STORAGE_SYNC, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            snapshot: { attendance: [item] },
            compactAttendance: true,
            catalogRevision:
              safeStorageGet(CATALOG_REVISION_STORE_KEY) || undefined,
          }),
        });
        const payload = (await response.json().catch(() => ({}))) as {
          message?: string;
          snapshot?: Partial<CloudSnapshot>;
        };
        if (!response.ok)
          throw new Error(
            payload.message || "No se pudo sincronizar la marcación.",
          );

        const confirmedItem =
          payload.snapshot?.attendance?.find(
            (serverItem) => serverItem.id === item.id,
          ) || null;
        if (!confirmedItem || confirmedItem.status !== "SINCRONIZADA")
          throw new Error(
            "PostgreSQL no confirmó la marcación. Actualiza la aplicación e inténtalo nuevamente.",
          );
        savedItem = confirmedItem;
        confirmedOnline = true;
        confirmedSnapshot = payload.snapshot;
      }

      const next = [
        savedItem,
        ...attendance.filter((currentItem) => currentItem.id !== savedItem.id),
      ];
      setAttendance(next);
      writeStore("bt-attendance", next);

      if (type === "SALIDA") {
        const tastingMovements: InventoryMovement[] = confirmedSnapshot?.movements?.filter(
          (movement) => movement.id === `DEG-${id}-900G` || movement.id === `DEG-${id}-85G`,
        ) || [
          ...(tasting900g > 0
            ? [
                {
                  id: `DEG-${id}-900G`,
                  marketId: selectedMarketId,
                  kind: "DEGUSTACION" as const,
                  quantity: tasting900g,
                  actorId: user.id,
                  actorName: user.name,
                  promoterId: user.id,
                  degustacionProductId: "PANETON_900G" as const,
                  degustacionProductLabel: "Panetón 900 g",
                  date: now.toISOString(),
                  status: syncStatus(),
                },
              ]
            : []),
          ...(tasting85g > 0
            ? [
                {
                  id: `DEG-${id}-85G`,
                  marketId: selectedMarketId,
                  kind: "DEGUSTACION" as const,
                  quantity: tasting85g,
                  actorId: user.id,
                  actorName: user.name,
                  promoterId: user.id,
                  degustacionProductId: "PANETON_85G" as const,
                  degustacionProductLabel: "Panetón 85 g",
                  date: now.toISOString(),
                  status: syncStatus(),
                },
              ]
            : []),
        ];
        const nextMovements = [...tastingMovements, ...movements];
        setMovements(nextMovements);
        writeStore("bt-inventory-movements", nextMovements);

        if (LOCAL_WAREHOUSE_DEMO && selectedWarehouse) {
          const nextWarehouses = warehouses.map((warehouse) =>
            warehouse.id === selectedWarehouse.id
              ? {
                  ...warehouse,
                  stock: {
                    ...warehouse.stock,
                    PANETON_900G: Math.max(
                      0,
                      Number(warehouse.stock.PANETON_900G) - tasting900g,
                    ),
                    PANETON_85G: Math.max(
                      0,
                      Number(warehouse.stock.PANETON_85G) - tasting85g,
                    ),
                  },
                  updatedAt: now.toISOString(),
                }
              : warehouse,
          );
          setWarehouses(nextWarehouses);
          writeStore("bt-demo-warehouses", nextWarehouses);
        }

        const closure: SessionClosure = {
          id: `CLOSE-${id}`,
          promoterId: user.id,
          promoterRole: user.role,
          promoterRoleLabel: user.roleLabel || user.role,
          marketId: selectedMarketId,
          clientId: attendanceClientId,
          tastingUsed,
          tasting900g,
          tasting85g,
          leads: contacts,
          closureType: "MANUAL",
          date: now.toISOString(),
          status: syncStatus(),
        };
        const currentClosures = readStore<SessionClosure[]>(
          "bt-session-closures",
          [],
        );
        writeStore("bt-session-closures", [closure, ...currentClosures]);
      }

      setMarkPhoto(null);
      setMarkPhotoUrl("");
      setMarkType(type === "ENTRADA" ? "SALIDA" : "ENTRADA");
      setView("LISTA");

      notify(
        confirmedOnline
          ? type === "SALIDA"
            ? "Salida sincronizada correctamente. Sesión finalizada."
            : "Entrada sincronizada correctamente"
          : type === "SALIDA"
            ? "Salida guardada en el dispositivo. Se sincronizará al recuperar conexión."
            : "Entrada guardada en el dispositivo. Se sincronizará al recuperar conexión.",
        !confirmedOnline,
      );

      // No cerrar sesión por una salida local sin confirmar en PostgreSQL.
      if (type === "SALIDA" && confirmedOnline) onLogout();
    } catch (error) {
      notify(
        error instanceof Error
          ? `No se guardó la marcación: ${error.message}`
          : "No se guardó la marcación.",
        true,
      );
    } finally {
      setAttendanceSaving(false);
    }
  };
  const saveAttendance = () => {
    if (attendanceSaving) return;
    if (!markClientId || !markPhoto || !markPhotoUrl || markPhotoUploading) {
      notify(
        markPhotoUploading
          ? "Espera a que la foto suba a DigitalOcean Spaces."
          : "Selecciona la tienda y sube la fotografía a DigitalOcean Spaces.",
        true,
      );
      return;
    }
    const latest = latestAttendanceForMarket(selectedMarketId);
    if (attendanceLimitReached(markType)) {
      notify(
        `Ya registraste el máximo de ${MAX_DAILY_ATTENDANCE_BY_TYPE} ${markType === "ENTRADA" ? "entradas" : "salidas"} por hoy.`,
        true,
      );
      return;
    }
    if (markType === "SALIDA" && (!latest || latest.type !== "ENTRADA")) {
      notify(
        "Primero debes registrar una entrada activa en este mercado.",
        true,
      );
      return;
    }
    if (markType === "ENTRADA" && latest?.type === "ENTRADA") {
      notify(
        "Ya tienes una entrada activa en este mercado. Marca Salida para cerrar la jornada.",
        true,
      );
      return;
    }
    // La salida registra automáticamente 0 panetones y 0 contactos.
    void finalizeAttendance();
  };
  // Misma normalización para el campo y para los botones − / + (media plancha en minis).
  const planchaHalfEligible = isMiniHalfPlanchaProduct(
    planchaLines[0]?.sku,
    saleCatalogProducts.find((item) => item.sku === planchaLines[0]?.sku)?.label,
  );
  const planchaStep = planchaHalfEligible ? 0.5 : 1;
  const changePlanchasInput = (value: string) => {
    if (value === "") {
      setPlanchasInput("");
      return;
    }
    const numericValue = Number(value);
    const normalized = planchaHalfEligible
      ? Math.max(0.5, Math.round(numericValue * 2) / 2)
      : Math.max(1, Math.trunc(numericValue));
    setPlanchasInput(String(normalized));
  };
  const saleForm = (
    <section className="sale-layout">
      <section className="sale-form">
        <span className="eyebrow">INFORMACIÓN</span>
        <h2>Registrar venta</h2>
        <p>Completa la compra para evaluar el canje.</p>
        {!administrative && (
          <div
            className={`attendance-gate ${sellingClients.length ? "ready" : "blocked"}`}
          >
            <Clock3 />
            <span>
              {sellingClients.length
                ? isRotativePromoter
                  ? "Venta habilitada para todos tus clientes asignados mientras tengas una Entrada activa."
                  : "Venta habilitada para clientes con Entrada activa."
                : isRotativePromoter
                  ? "Debes marcar una Entrada antes de registrar ventas."
                  : "Debes marcar Entrada en el cliente antes de registrar una venta."}
            </span>
          </div>
        )}
        {!administrative && (
          <SelectField
            label="Cliente *"
            value={clientId}
            onChange={setClientId}
            items={sellingClients.map((client) => ({
              value: client.id,
              label: `${client.code} · ${client.name}`,
            }))}
            placeholder={
              sellingClients.length
                ? isRotativePromoter
                  ? "Seleccionar cliente asignado"
                  : "Seleccionar cliente con Entrada activa"
                : isRotativePromoter
                  ? "Sin Entrada activa"
                  : "Sin clientes con Entrada activa"
            }
          />
        )}
        <Field label="Tipo de ingreso">
          <div className="mode-switch">
            <button
              className={mode === "UNIDADES" ? "selected" : ""}
              onClick={() => setMode("UNIDADES")}
              data-testid="button-mode-unidades"
            >
              <ShoppingBag /> Unidades
            </button>
            <button
              className={mode === "PLANCHAS" ? "selected" : ""}
              onClick={() => setMode("PLANCHAS")}
              data-testid="button-mode-planchas"
            >
              <PackageCheck /> Planchas
            </button>
          </div>
        </Field>
        {mode === "UNIDADES" ? (
          <div className="form-grid">
            <SelectField
              label="Producto *"
              value={sku}
              onChange={setSku}
              items={unitProducts.map((product) => ({
                value: product.sku,
                label: product.label,
              }))}
            />
            <Field label="Unidades (máximo 5)">
              <Input
                type="number"
                value={unitQtyInput}
                onChange={(value) =>
                  setUnitQtyInput(
                    value === ""
                      ? ""
                      : String(
                          Math.max(1, Math.min(5, Math.trunc(Number(value)))),
                        ),
                  )
                }
                min={1}
                max={5}
                testId="input-sale-units"
              />
            </Field>
            <Field label={administrative ? "Precio unitario (S/) · opcional" : "Precio unitario (S/) *"} className="full-field">
              <Input
                type="number"
                value={unitPriceSoles}
                onChange={setUnitPriceSoles}
                min={administrative ? 0 : 0.01}
                step={0.01}
                placeholder="0.00"
                testId="input-unit-price"
              />
            </Field>
            <Field label="Presentación *">
              <select
                className="select"
                value={selectedProduct?.presentation || presentation}
                disabled
                data-testid="select-sale-presentation"
                title="La presentación se toma automáticamente del módulo Marcas"
              >
                <option value={selectedProduct?.presentation || presentation}>
                  {selectedProduct?.presentation || presentation}
                </option>
              </select>
            </Field>
          </div>
        ) : (
          <div className="plancha-box">
            <Field label="Tipo de plancha *">
              <select
                className="select"
                value={planchaType}
                onChange={(event) => {
                  const nextType = event.target.value as "FLAT" | "MIX";
                  setPlanchaType(nextType);
                  if (nextType === "FLAT") {
                    setPlanchaLines((current) => [current[0] || newPlanchaLine()]);
                  } else {
                    setPlanchaLines((current) =>
                      current.length >= 2
                        ? current
                        : [current[0] || newPlanchaLine(), newPlanchaLine(1)],
                    );
                  }
                }}
                data-testid="select-plancha-type"
              >
                <option value="FLAT">Plancha Flat</option>
                <option value="MIX">Plancha Mix</option>
              </select>
            </Field>
            {planchaType === "FLAT" && (
              <Field label="Cantidad de planchas">
                <div className="qty-stepper">
                <button
                  type="button"
                  className="qty-btn"
                  aria-label="Quitar plancha"
                  data-testid="button-planchas-minus"
                  onClick={() => changePlanchasInput(String((Number(planchasInput) || 0) - planchaStep))}
                >
                  <Minus />
                </button>
                <Input
                  type="number"
                  value={planchasInput}
                  onChange={changePlanchasInput}
                  min={
                    isMiniHalfPlanchaProduct(
                      planchaLines[0]?.sku,
                      saleCatalogProducts.find((item) => item.sku === planchaLines[0]?.sku)?.label,
                    )
                      ? 0.5
                      : 1
                  }
                  step={
                    isMiniHalfPlanchaProduct(
                      planchaLines[0]?.sku,
                      saleCatalogProducts.find((item) => item.sku === planchaLines[0]?.sku)?.label,
                    )
                      ? 0.5
                      : 1
                  }
                  testId="input-sale-planchas"
                />
                <button
                  type="button"
                  className="qty-btn primary"
                  aria-label="Agregar plancha"
                  data-testid="button-planchas-plus"
                  onClick={() => changePlanchasInput(String((Number(planchasInput) || 0) + planchaStep))}
                >
                  <Plus />
                </button>
                </div>
              </Field>
            )}
            {planchaType === "MIX" && (
              <p className="formula">
                El sistema calculará las planchas automáticamente según las unidades y la equivalencia de cada producto.
              </p>
            )}
            {planchaLines.map((line, index) => {
              const product = saleCatalogProducts.find((item) => item.sku === line.sku) || saleCatalogProducts[0];
              const unitsPerPlancha = unitsPerPlanchaBySku[line.sku] || 6;
              const expectedFlatUnits = requestedFlatPlanchas * unitsPerPlancha;
              return (
                <div className="plancha-line" key={line.id}>
                  <Field label={planchaType === "MIX" ? `Producto ${index + 1} *` : "Producto *"}>
                    <select
                      className="select"
                      value={line.sku}
                      onChange={(event) => {
                        const nextSku = event.target.value;
                        const nextProduct = planchaProductsCatalog.find((item) => item.sku === nextSku);
                        setPlanchaLines((current) =>
                          current.map((item) =>
                            item.id === line.id
                              ? {
                                  ...item,
                                  sku: nextSku,
                                  presentation: nextProduct?.presentation || item.presentation,
                                  units:
                                    planchaType === "FLAT"
                                      ? String(requestedFlatPlanchas * (unitsPerPlanchaBySku[nextSku] || 6))
                                      : item.units,
                                }
                              : item,
                          ),
                        );
                      }}
                    >
                      {planchaProductsCatalog.map((item) => (
                        <option value={item.sku} key={item.sku}>{item.label}</option>
                      ))}
                    </select>
                  </Field>
                  <div className="brand-mix">
                    <Field label="Unidades *">
                      <Input
                        type="number"
                        value={planchaType === "FLAT" ? String(expectedFlatUnits) : line.units}
                        onChange={(value) =>
                          setPlanchaLines((current) =>
                            current.map((item) =>
                              item.id === line.id
                                ? { ...item, units: value === "" ? "" : String(Math.max(0, Math.trunc(Number(value)))) }
                                : item,
                            ),
                          )
                        }
                        min={1}
                      />
                    </Field>
                    <Field label={administrative ? "Precio unitario (S/) · opcional" : "Precio unitario (S/) *"}>
                      <Input
                        type="number"
                        value={line.unitPrice}
                        onChange={(value) =>
                          setPlanchaLines((current) =>
                            current.map((item) => item.id === line.id ? { ...item, unitPrice: value } : item),
                          )
                        }
                        min={administrative ? 0 : 0.01}
                        step={0.01}
                        placeholder="0.00"
                      />
                    </Field>
                    <Field label="Presentación *">
                      <select
                        className="select"
                        value={product?.presentation || line.presentation}
                        disabled
                        title="La presentación se toma automáticamente del módulo Marcas"
                      >
                        <option value={product?.presentation || line.presentation}>
                          {product?.presentation || line.presentation}
                        </option>
                      </select>
                    </Field>
                  </div>
                  <p className="formula">
                    {product.label} · {unitsPerPlancha} unidades por plancha
                    {isMiniHalfPlanchaProduct(line.sku, product?.label)
                      ? " · 24 und (1/2 plancha) = 2 Avenas · 1 plancha (48 und) o más = 4 Avenas"
                      : ""}
                  </p>
                  {planchaType === "MIX" && planchaLines.length > 2 && (
                    <Btn
                      type="button"
                      variant="outline"
                      onClick={() => setPlanchaLines((current) => current.filter((item) => item.id !== line.id))}
                    >
                      Eliminar producto
                    </Btn>
                  )}
                </div>
              );
            })}
            {planchaType === "MIX" && (
              <Btn
                type="button"
                variant="outline"
                onClick={() => setPlanchaLines((current) => [...current, newPlanchaLine(current.length)])}
              >
                Agregar Producto
              </Btn>
            )}
            <div className={`mix-status ${validMix ? "valid" : "invalid"}`}>
              {validMix ? (
                <><CheckCircle2 /> {planchaType === "FLAT"
                  ? miniHalfPlanchaCanje
                    ? "1/2 Plancha válida · 24 unidades"
                    : "Plancha Flat válida"
                  : miniHalfPlanchaCanje
                    ? "Mix válido: 1/2 plancha · 24 unidades elegibles"
                    : `Mix válido: ${planchas} planchas · ${totalMix} unidades`}</>
              ) : (
                <>
                  {planchaType === "FLAT"
                    ? `Este producto requiere ${requestedFlatPlanchas * (unitsPerPlanchaBySku[planchaLines[0]?.sku] || 6)} unidades para ${requestedFlatPlanchas} plancha(s).`
                    : "Agrega al menos 2 productos. Para TODINNITO 85GR, MINI COSTA MINIONS 80G y MINI COSTA JURASSIC 80G, la suma puede completar 24 und (1/2 plancha) o 48 und (1 plancha)."}
                </>
              )}
            </div>
          </div>
        )}
        <div className="order-total">
          <span>Total calculado</span>
          <strong>{formatSoles(saleAmount)}</strong>
          <small>
            {mode === "PLANCHAS"
              ? `${formatKilos(orderWeightKg)} total · ${formatKilos(weightPerPlanchaKg)} por plancha`
              : `${formatKilos(orderWeightKg)} de producto`}
          </small>
        </div>
        <div className={`bonus-box ${bonus ? "active" : ""}`}>
          <Gift />
          <div>
            <small>{bonus ? "CANJE ACTIVADO" : "SIN CANJE"}</small>
            <strong>
              {bonus || (sinCanjeChosen ? "Venta sin canjes: solo se registra el Panetón" : "La compra aún no activa una bonificación")}
            </strong>
            {bonus && mode !== "PLANCHAS" && (
              <small>
                {requiredRedemptionEntries(requiredRedemptions)
                  .map(
                    ([itemId, quantity]) =>
                      `${quantity} ${redemptionLabel(itemId)}`,
                  )
                  .join(" · ")}{" "}
                · ${redemptionTotal} disponibles
              </small>
            )}
            {masterRuleMatch && (
              <small>
                Escala aplicada: {masterRuleMatch.rule.name} ({masterRuleMatch.rule.code})
              </small>
            )}
            {bonus && mode === "PLANCHAS" && (
              <>
                <small>
                  Posibles por dinámica:{" "}
                  {requiredRedemptionEntries(requiredRedemptions)
                    .map(
                      ([itemId, quantity]) =>
                        `${quantity} ${redemptionLabel(itemId)}`,
                    )
                    .join(" · ")}
                </small>
                <small>
                  A descontar del almacén:{" "}
                  {requiredRedemptionEntries(redemptionsToConsume).length
                    ? requiredRedemptionEntries(redemptionsToConsume)
                        .map(
                          ([itemId, quantity]) =>
                            `${quantity} ${redemptionLabel(itemId)}`,
                        )
                        .join(" · ")
                    : "0 unidades"}
                </small>
              </>
            )}
          </div>
        </div>
        {!saleWithoutCanje && bonus && mode === "PLANCHAS" && planchas >= 10 && (
          <Field label="Dinámica de canje *">
            <select
              className="select"
              value={effectivePlanchaAccessory}
              onChange={(event) =>
                setPlanchaAccessory(
                  event.target.value as "MANDIL" | "BATEA" | "NINGUNO",
                )
              }
              data-testid="select-canje-dinamica"
            >
              {availablePlanchaAccessories.map((accessory) => (
                <option value={accessory} key={accessory}>
                  {accessory === "MANDIL"
                    ? "Con Mandil"
                    : accessory === "BATEA"
                      ? "Con Batea"
                      : accessoryOptions.length
                        ? "Sin Mandil / Batea"
                        : programLabel(effectiveCanjeProgram)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {!saleWithoutCanje && bonus && mode === "PLANCHAS" && planchas >= 80 && !miniOnlyPlancha && (
          <Field label="Multiplicador solicitado *">
            <select
              className="select"
              value={planchaMultiplier}
              onChange={(event) => setPlanchaMultiplier(Number(event.target.value))}
              data-testid="select-canje-multiplicador"
            >
              <option value={1}>Sin multiplicador (x1)</option>
              <option value={2}>x2 · requiere aprobación Trade</option>
              <option value={3}>x3 · requiere aprobación Trade</option>
              <option value={4}>x4 · requiere aprobación Trade</option>
            </select>
          </Field>
        )}
        {!punoWithoutCanje && unitProductWithoutCanje && (
          <div className="notice" data-testid="notice-unit-no-canje">
            <strong>{UNIT_NO_CANJE_TITLE}</strong>
            <p>{UNIT_NO_CANJE_DETAIL}</p>
          </div>
        )}
        {bateaFallbackNotice && effectiveCanjeProgram === bateaFallbackNotice.to && (
          <div className="notice" data-testid="notice-sin-batea-antigua">
            <strong>Sin {bateaFallbackNotice.item} en el almacén: se usa {programFullLabel(bateaFallbackNotice.to)}</strong>
            <p>
              {programFullLabel(bateaFallbackNotice.from)} lleva {bateaFallbackNotice.item} y el almacén del mercado no tiene. El canje se
              calculó con {programFullLabel(bateaFallbackNotice.to)}.
            </p>
          </div>
        )}
        {minimumNotice && (
          <div className="notice" data-testid="notice-tacna-no-canje">
            <strong>{minimumNotice}</strong>
            <p>Para unidades y por debajo de ese mínimo se usa {programLabel(effectiveCanjeProgram)}.</p>
          </div>
        )}
        {!forcedWithoutCanje && (
          <div className="canje-program" data-testid="canje-program">
            <span className="canje-program-label">Tipo de canje</span>
            <div className="canje-program-options" role="radiogroup" aria-label="Tipo de canje">
              {canjeGroups.map((group) => {
                const active = canjeGroup === group.id;
                const single = group.programs.length === 1;
                return (
                  <button
                    key={group.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`canje-program-option has-color${active ? " is-active" : ""}`}
                    style={dynColorStyle(groupColor(group.id))}
                    onClick={() => setCanjeProgram(active ? effectiveCanjeProgram : group.available[0].id)}
                    data-testid={`button-canje-${canjeGroupTestKey(group.id)}`}
                  >
                    <strong>{group.name}</strong>
                    <small>
                      {single
                        ? group.programs[0].detail
                        : group.available.length > 1
                          ? group.available.map((program) => program.versionName).join(" o ")
                          : `Versión ${group.available[0].versionName.toLowerCase()}`}
                    </small>
                  </button>
                );
              })}
            </div>
            {sinCanjeChosen && (
              <div className="notice" data-testid="notice-venta-sin-canjes">
                <strong>Venta sin canjes</strong>
                <p>Solo se registra la venta del Panetón: no lleva combos ni descuenta productos de canje del Almacén.</p>
              </div>
            )}
            {lecheBlockedByMinis && (
              <div className="notice" data-testid="notice-leche-sin-minis">
                <strong>{programLabel(effectiveCanjeProgram)}</strong>
                <p>Este canje solo aplica a planchas de Todinno, Costa o Pasqualino (mayor a 800 g). Esta venta no lleva canje.</p>
              </div>
            )}
            {(() => {
              const group = canjeGroups.find((entry) => entry.id === canjeGroup);
              if (!group || sinCanjeChosen || group.programs.length < 2 || group.available.length < 2) return null;
              const groupKey = canjeGroupTestKey(group.id);
              return (
                <div className="canje-program-sub" role="radiogroup" aria-label="Escala" data-testid="canje-escala">
                  <span className="canje-program-sub-label">Escala {group.name}</span>
                  {group.available.map((program, index) => {
                    const availability = programAvailability(program, programContext);
                    const blocked = !availability.ok && availability.reason === "MINIMO";
                    const versionKey = group.available.length === 2 ? (index === 0 ? "nueva" : "antigua") : `v${index + 1}`;
                    return (
                      <button
                        key={program.id}
                        type="button"
                        role="radio"
                        aria-checked={effectiveCanjeProgram === program.id}
                        disabled={blocked}
                        className={`canje-program-option has-color${effectiveCanjeProgram === program.id ? " is-active" : ""}`}
                        style={dynColorStyle(groupColor(group.id))}
                        onClick={() => setCanjeProgram(program.id)}
                        data-testid={`button-canje-${groupKey}-${versionKey}`}
                      >
                        <strong>{program.versionName}</strong>
                        <small>{blocked && !availability.ok ? availability.message : program.detail}</small>
                      </button>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        )}
        {punoWithoutCanje && (
          <div className="notice" data-testid="notice-zone-no-canje">
            <strong>{saleNoCanjeTitle}: venta sin canje</strong>
            <p>
              {saleNoCanjeZone === "CLIENTE"
                ? "Las ventas a este cliente no generan bonificaciones ni descuentan productos de canje del Almacén."
                : `Las ventas en ${saleNoCanjeZone === "PUNO" ? "Puno" : "Juliaca"} no generan bonificaciones ni descuentan productos de canje del Almacén.`}
            </p>
          </div>
        )}
        {!saleWithoutCanje && bonus && mode === "PLANCHAS" && (
          <p className="sale-form-note">
            Canje calculado automáticamente: {bonus}
            {selectedWarehouse ? ` · Almacén: ${selectedWarehouse.name}` : " · Mercado sin almacén asignado"}
          </p>
        )}
        {bonus && missingRedemption && (
          <div className="stock-warning">
            <PackageCheck /> No hay stock suficiente de{" "}
            {redemptionLabel(missingRedemption[0])} en el almacén del mercado para este canje.
          </div>
        )}
        {bonus && canjeCount === 3 && (
          <p
            className={`sale-form-note ${exceptionNeedsComment ? "error" : ""}`}
          >
            {exceptionNeedsComment
              ? "Agrega un comentario para justificar la excepción de 3 canjes."
              : "Excepción de 3 canjes registrada con comentario."}
          </p>
        )}
        <Field label="Comentario (opcional)">
          <textarea
            className="input textarea"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="Agrega una observación de la visita o venta"
            maxLength={300}
            rows={3}
            data-testid="input-sale-comment"
          />
        </Field>
        {requiresTradeApproval && (
          <div className="trade-warning">
            <ShieldCheck /> Esta venta requiere aprobación Trade. Al enviarla no aparecerá en Ventas ni reportes hasta ser aprobada.
          </div>
        )}
        <div className="evidence-grid">
          <PhotoField
            label="Foto de boleta *"
            hint="Selecciona una foto desde galería"
            file={receipt}
            setFile={setReceipt}
            uploadedUrl={receiptUrl}
            uploading={receiptUploading}
            source="gallery"
          />
          <PhotoField
            label={bonus ? "Cliente con canje *" : "Cliente *"}
            hint={
              bonus
                ? "Selecciona la foto del canje desde galería"
                : mode === "PLANCHAS"
                  ? "Selecciona la foto del cliente desde galería"
                  : "No requerida sin canje"
            }
            file={exchange}
            setFile={setExchange}
            disabled={!exchangeEvidenceRequired}
            uploadedUrl={exchangeUrl}
            uploading={exchangeUploading}
            source="gallery"
          />
        </div>
        {hasCanje && (
          <Field label="Nombre Cliente Final *">
            <Input
              value={finalClientName}
              onChange={setFinalClientName}
              placeholder="Nombre de quien recibe el canje"
              maxLength={120}
              testId="input-sale-final-client"
            />
          </Field>
        )}
        <div className="form-actions">
          <div className="form-actions-total" aria-live="polite">
            <span>Total</span>
            <strong>{formatSoles(Number.isFinite(saleAmount) ? saleAmount : 0)}</strong>
          </div>
          <Btn
            variant="outline"
            onClick={() =>
              administrative ? administrative.close() : setView("LISTA")
            }
          >
            Cancelar
          </Btn>
          <Btn
            disabled={!canConfirm}
            onClick={saveSale}
            testId="button-save-sale"
          >
            <CheckCircle2 /> {requiresTradeApproval ? "Solicitar aprobación Trade" : "Guardar venta"}
          </Btn>
        </div>
      </section>
      <aside className="recent">
        <h3>Resumen del registro</h3>
        <p>Validación de compra, precio y peso.</p>
        <div className="check-list">
          <p className="check">
            <Check />{" "}
            {administrative
              ? "Registro administrativo"
              : "Cliente con Entrada activa"}
          </p>
          <p className="check">
            <Check /> {total} unidades registradas
          </p>
          <p className="check">
            <Check /> Total:{" "}
            {formatSoles(Number.isFinite(saleAmount) ? saleAmount : 0)}
          </p>
          <p className="check">
            <Check /> Peso: {formatKilos(orderWeightKg)}
          </p>
          <p className="check">
            <Gift />{" "}
            {bonus
              ? `${canjeCount} canje${canjeCount === 1 ? "" : "s"} · ${bonus}`
              : "Sin canje"}
          </p>
        </div>
      </aside>
    </section>
  );
  if (administrative) return saleForm;
  if (!selectedMarket || !selectedClientId)
    return (
      <main className="promoter-page">
        <div className="promoter-setup">
          <span className="eyebrow">INICIO DE JORNADA</span>
          <h1>Selecciona tu visita</h1>
          <p>
            Primero elige el mercado donde trabajarás y luego el cliente que
            visitarás.
          </p>
          {selectableMarkets.length ? (
            <>
              <SelectField
                label="Mercado *"
                value={selectedMarketId}
                onChange={(value) => {
                  setSelectedMarketId(value);
                  setSelectedClientId("");
                }}
                items={selectableMarkets.map((item) => ({
                  value: item.id,
                  label: `${item.name} · ${item.district}`,
                }))}
              />
              <SelectField
                label="Cliente a visitar *"
                value={selectedClientId}
                onChange={setSelectedClientId}
                items={available.map((client) => ({
                  value: client.id,
                  label: `${client.code} · ${client.name}`,
                }))}
                placeholder={
                  selectedMarketId
                    ? available.length
                      ? "Seleccionar cliente"
                      : "No hay clientes en este mercado"
                    : "Primero selecciona un mercado"
                }
              />
              <p className="setup-hint">
                <CheckCircle2 /> Al elegir el cliente se habilitarán tus módulos
                de trabajo.
              </p>
            </>
          ) : (
            <div className="no-market">
              <MapPin />
              <h2>
                {promoterAssignment
                  ? "Sin mercados asignados"
                  : "No hay mercados disponibles"}
              </h2>
              <p>
                {promoterAssignment
                  ? "Solicita al analista que te asigne al menos un mercado y sus clientes."
                  : "Solicita al analista que cargue un mercado antes de iniciar la jornada."}
              </p>
            </div>
          )}
        </div>
      </main>
    );
  // Datos de la pantalla de Inicio (solo lectura de lo que ya está en el dispositivo).
  const homeJornada = isRotativePromoter ? latestAttendanceToday : activeMarketEntry;
  const homeTodaySales = mineSales.filter((sale) => attendanceDay(sale.date) === today);
  const homeRecentSales = [...mineSales]
    .sort((first, second) => new Date(second.date).getTime() - new Date(first.date).getTime())
    .slice(0, 3);
  const homePending =
    mineSales.filter((item) => item.status !== "SINCRONIZADA").length +
    mineAttendance.filter((item) => item.status !== "SINCRONIZADA").length;
  const homeClientName =
    clients.find((client) => client.id === selectedClientId)?.name || "Cliente";
  return (
    <main className={`promoter-page module-${module.toLowerCase()}`}>
      <div className="promoter-layout">
        <PromoterNav
          active={module}
          onChange={(value) => {
            setModule(value);
            setView("LISTA");
            setSearch("");
          }}
        />
        <div className="promoter-content">
          {module === "INICIO" ? (
            <PromoterHome
              user={user}
              now={attendanceClock}
              marketName={selectedMarket.name}
              clientName={homeClientName}
              jornada={homeJornada}
              todaySales={homeTodaySales}
              recentSales={homeRecentSales}
              pendingCount={homePending}
              syncBusy={manualSyncBusy}
              syncMessage={manualSyncMessage}
              noCanjeZone={noCanjeZoneTitle(
                noCanjeZoneOf(selectedMarket, clients.find((client) => client.id === selectedClientId)),
                clients.find((client) => client.id === selectedClientId)?.name,
              )}
              onSync={requestManualSync}
              onNewSale={() => {
                setModule("VENTAS");
                setView("NUEVA");
              }}
              onAttendance={() => {
                setModule("MARCACIONES");
                setView("NUEVA");
              }}
              onHistory={() => {
                setModule("VENTAS");
                setView("LISTA");
                setSearch("");
              }}
            />
          ) : (
          <>
          <div className="promoter-head">
            <div>
              <span className="crumb">
                INICIO / PROCESAMIENTO DE PEDIDOS /{" "}
                {module === "VENTAS" ? "VENTAS" : "TURNOS Y ASISTENCIAS"}
              </span>
              <h1>
                {module === "VENTAS" ? (
                  view === "LISTA" ? (
                    <>
                      Mis ventas <small>{mineSales.length} registros</small>
                    </>
                  ) : (
                    "Añadir venta"
                  )
                ) : view === "LISTA" ? (
                  "Registros de marcación"
                ) : (
                  "Añadir registro de marcación"
                )}
              </h1>
              <p>
                {selectedMarket.name} · {user.name} · Rol:{" "}
                {user.roleLabel || user.role}
              </p>
            </div>
            {view === "LISTA" && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <Btn variant="outline" onClick={requestManualSync} testId="button-manual-sync">
                  <RefreshCw /> {manualSyncBusy ? "Sincronizando..." : "Sincronizar ahora"}
                </Btn>
                <Btn
                onClick={() => setView("NUEVA")}
                testId={`button-new-${module.toLowerCase()}`}
              >
                <Plus /> Nueva {module === "VENTAS" ? "venta" : "marcación"}
                </Btn>
              </div>
            )}
          </div>
          {view === "LISTA" && (
            <div role="status" aria-live="polite" style={{ padding: "8px 0", fontSize: 13 }}>
              {module === "VENTAS"
                ? `${mineSales.filter((item) => item.status === "PENDIENTE").length} venta(s) pendiente(s)`
                : `${mineAttendance.filter((item) => item.status === "PENDIENTE").length} marcación(es) pendiente(s)`}
              {manualSyncMessage ? ` · ${manualSyncMessage}` : ""}
            </div>
          )}
          <div className="market-banner">
            <span className="market-pin">
              <MapPin />
            </span>
            <div>
              <small>MERCADO SELECCIONADO</small>
              <strong>{selectedMarket.name}</strong>
              <p>
                {selectedMarket.district} · {selectedMarket.province} ·{" "}
                {selectedMarket.department}
              </p>
            </div>
            <StatusPill status="ACTIVO" />
          </div>
          {module === "VENTAS" && view === "LISTA" && (
            <div className="filters">
              <section className="dark-panel">
                <div className="dark-search">
                  <Search />
                  <Input
                    value={search}
                    onChange={setSearch}
                    placeholder="Escribe para buscar"
                    testId="input-search-sales"
                  />
                </div>
                {filteredSales.length ? (
                  <div className="sale-table">
                    <div className="sale-row header">
                      <span>Ticket</span>
                      <span>Compra</span>
                      <span>Totales</span>
                      <span>Tienda y ubicación</span>
                      <span>Promotor</span>
                      <span>Fecha y hora</span>
                    </div>
                    {filteredSales.map((sale) => (
                      <div className="sale-row" key={sale.id}>
                        <span>
                          <em className="ticket">{sale.id}</em>
                        </span>
                        <span className="product-cell">
                          <PackageCheck />
                          <span>
                            <strong>
                              {sale.mode === "PLANCHAS"
                                ? `${sale.planchas} plancha(s) · ${
                                    sale.planchaType === "MIX" ||
                                    (!sale.planchaType && (sale.planchaLines?.length || 0) > 1)
                                      ? "Mix de marcas"
                                      : "Plancha Flat"
                                  }`
                                : `${sale.units} unidad(es)`}
                            </strong>
                            <small>
                              {sale.bonus
                                ? `${sale.redemptionCount ?? 1} canje${(sale.redemptionCount ?? 1) === 1 ? "" : "s"} · ${sale.bonus}`
                                : sale.canjeProgram === "SIN_CANJE"
                                  ? "Venta sin canjes (solo Panetón)"
                                  : "Venta sin canje"}
                              {sale.comment ? ` · ${sale.comment}` : ""}
                            </small>
                          </span>
                        </span>
                        <span>
                          <strong>{sale.units} und.</strong>
                          <small>
                            {sale.mode} · {formatKilos(sale.weightKg)}
                          </small>
                        </span>
                        <span className="store-cell">
                          <Store />
                          <span>
                            <strong>
                              {
                                clients.find(
                                  (client) => client.id === sale.clientId,
                                )?.name
                              }
                            </strong>
                            <small>{selectedMarket.name}</small>
                            <small>
                              {saleMarketLocationText(sale, markets)}
                            </small>
                          </span>
                        </span>
                        <span>
                          <strong>{user.name}</strong>
                          <small>Rol: {user.roleLabel || user.role}</small>
                        </span>
                        <span>
                          <strong>{formatDate(sale.date)}</strong>
                          <small>
                            {sale.status !== "SINCRONIZADA" && syncRejections[sale.id] ? "RECHAZADA" : sale.status}
                          </small>
                        </span>
                        {sale.status !== "SINCRONIZADA" && syncRejections[sale.id] && (
                          <div
                            className="sale-rejection"
                            role="alert"
                            data-testid={`sale-rejection-${sale.id}`}
                            style={{ gridColumn: "1 / -1", marginTop: 6, padding: "8px 10px", borderRadius: 8, background: "rgba(220, 38, 38, 0.08)", border: "1px solid rgba(220, 38, 38, 0.35)", fontSize: 12, lineHeight: 1.4 }}
                          >
                            <strong>No se pudo enviar:</strong> {syncRejections[sale.id].message}
                            <br />
                            Si ya se cargó el stock, toca "Sincronizar ahora". Si el canje no se entregó, descarta la venta y regístrala de nuevo con el canje correcto.
                            <div style={{ marginTop: 6 }}>
                              <Btn variant="outline" onClick={() => discardRejectedSale(sale)} testId={`button-discard-sale-${sale.id}`}>
                                Descartar venta
                              </Btn>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="dark-empty">
                    <ShoppingBag />
                    <h3>Aún no hay ventas</h3>
                    <p>Registra tu primera venta en este mercado.</p>
                    <Btn onClick={() => setView("NUEVA")}>
                      <Plus /> Nueva venta
                    </Btn>
                  </div>
                )}
              </section>
              <aside className="filter-bar">
                <h3>Filtros</h3>
                <label>Tipo de venta</label>
                <div className="filter-switch">
                  {(["TODO", "UNIDADES", "PLANCHAS"] as const).map((value) => (
                    <button
                      className={modeFilter === value ? "active" : ""}
                      key={value}
                      onClick={() => setModeFilter(value)}
                      data-testid={`filter-${value.toLowerCase()}`}
                    >
                      {value === "TODO"
                        ? "Todo"
                        : value.charAt(0) + value.slice(1).toLowerCase()}
                    </button>
                  ))}
                </div>
                <label>Buscar tienda o ticket</label>
                <Input
                  value={search}
                  onChange={setSearch}
                  placeholder="Escribe para buscar"
                />
              </aside>
            </div>
          )}
          {module === "MARCACIONES" && view === "LISTA" && (
            <section className="dark-panel">
              <div className="dark-search">
                <Search />
                <Input
                  value={search}
                  onChange={setSearch}
                  placeholder="Escribe para buscar"
                  testId="input-search-attendance"
                />
              </div>
              {filteredAttendance.length ? (
                <div className="mark-table">
                  <div className="mark-row header">
                    <span>Tienda</span>
                    <span>Departamento</span>
                    <span>Promotor</span>
                    <span>Evento</span>
                    <span>Fecha y hora</span>
                    <span>Evidencia</span>
                  </div>
                  {filteredAttendance.map((item) => {
                    const market = markets.find(
                      (current) => current.id === item.marketId,
                    );
                    return (
                      <div className="mark-row" key={item.id}>
                        <span className="store-cell">
                          <Store />
                          <span>
                            <strong>
                              {clients.find(
                                (client) => client.id === item.clientId,
                              )?.name || "Tienda"}
                            </strong>
                            <small>
                              {
                                clients.find(
                                  (client) => client.id === item.clientId,
                                )?.code
                              }
                            </small>
                          </span>
                        </span>
                        <span>
                          <strong>
                            {market?.department || "No identificado"}
                          </strong>
                          <small>
                            {market?.name || "Mercado no identificado"}
                          </small>
                        </span>
                        <span>
                          <strong>{user.name}</strong>
                          <small>Rol: {user.roleLabel || user.role}</small>
                        </span>
                        <span>
                          <span
                            className={`sales-flag ${item.type === "ENTRADA" ? "yes" : "no"}`}
                          >
                            {item.type}
                          </span>
                        </span>
                        <span>
                          <strong>{formatDate(item.date)}</strong>
                          <small>{item.status}</small>
                        </span>
                        <span className="evidence-cell">
                          <Camera />
                          <small>Foto</small>
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="dark-empty">
                  <Clock3 />
                  <h3>Aún no hay marcaciones</h3>
                  <p>Registra tu primera entrada en una tienda.</p>
                  <Btn onClick={() => setView("NUEVA")}>
                    <Plus /> Nueva marcación
                  </Btn>
                </div>
              )}
            </section>
          )}
          {view === "NUEVA" && module === "MARCACIONES" && (
            <section className="dark-form">
              <div className="form-section-title">Información</div>
              <div className="dark-form-body">
                <SelectField
                  label="Tienda *"
                  value={markClientId}
                  onChange={setMarkClientId}
                  items={available.map((client) => ({
                    value: client.id,
                    label: `${client.code} · ${client.name}`,
                  }))}
                />
                <SelectField
                  label="Evento *"
                  value={markType}
                  onChange={(value) =>
                    setMarkType(value as "ENTRADA" | "SALIDA")
                  }
                  items={
                    hasActiveMarketSession
                      ? [
                          {
                            value: "SALIDA",
                            label: `Salida (${todayAttendanceCount("SALIDA")}/${MAX_DAILY_ATTENDANCE_BY_TYPE})`,
                          },
                        ]
                      : [
                          {
                            value: "ENTRADA",
                            label: `Entrada (${todayAttendanceCount("ENTRADA")}/${MAX_DAILY_ATTENDANCE_BY_TYPE})`,
                          },
                        ]
                  }
                />
                <div
                  className={`attendance-gate ${attendanceLimitReached(markType) ? "blocked" : "ready"}`}
                >
                  <Clock3 />
                  <span>
                    {attendanceLimitReached(markType)
                      ? `Ya registraste el máximo de ${MAX_DAILY_ATTENDANCE_BY_TYPE} ${markType === "ENTRADA" ? "entradas" : "salidas"} por hoy.`
                      : hasActiveMarketSession
                        ? "Tienes una Entrada activa en este mercado. Puedes marcar la Salida en cualquiera de sus tiendas."
                        : "No tienes una sesión abierta en este mercado. Registra una Entrada para iniciar la jornada."}
                  </span>
                </div>
                <PhotoField
                  label="Foto *"
                  hint="Foto del promotor realizando la marcación"
                  file={markPhoto}
                  setFile={setMarkPhoto}
                  uploadedUrl={markPhotoUrl}
                  uploading={markPhotoUploading}
                />
              </div>
              <div className="dark-actions">
                <Btn variant="outline" onClick={() => setView("LISTA")}>
                  Cancelar
                </Btn>
                <Btn
                  disabled={
                    !markClientId ||
                    !markPhotoUrl ||
                    markPhotoUploading ||
                    attendanceSaving ||
                    attendanceLimitReached(markType)
                  }
                  onClick={saveAttendance}
                  testId="button-save-attendance"
                >
                  <CheckCircle2 /> {attendanceSaving ? "Guardando..." : "Guardar marcación"}
                </Btn>
              </div>
            </section>
          )}
          {view === "NUEVA" && module === "VENTAS" && saleForm}
          </>
          )}
        </div>
      </div>
    </main>
  );
}

function ClientApp({
  user,
  clients,
  sales,
  markets,
}: {
  user: AppUser;
  clients: Client[];
  sales: Sale[];
  markets: Market[];
}) {
  const client = clients.find(
    (item) => item.id === user.clientId || item.code === user.clientId,
  );
  const market = client
    ? markets.find((item) => item.id === client.marketId)
    : undefined;
  const clientSales = client
    ? sales
        .filter((sale) => sale.clientId === client.id)
        .sort((first, second) => second.date.localeCompare(first.date))
    : [];
  const totalUnits = clientSales.reduce(
    (sum, sale) => sum + (Number(sale.units) || 0),
    0,
  );
  const totalSoles = clientSales.reduce(
    (sum, sale) => sum + (Number(sale.amountSoles) || 0),
    0,
  );

  // Canjes recibidos: artículos guardados en la venta o, en ventas antiguas,
  // el texto de bonificación.
  const saleCanjeItems = (sale: Sale) => {
    const items = sale.redemptionItems && Object.keys(sale.redemptionItems).length
      ? sale.redemptionItems
      : parseBonusItems(effectiveSaleBonus(sale));
    return (Object.entries(items) as Array<[RedemptionItemId, number]>)
      .filter(([, quantity]) => Number(quantity) > 0)
      .map(([itemId, quantity]) => ({ itemId, quantity: Number(quantity) }));
  };
  const totalCanjeItems = clientSales.reduce(
    (sum, sale) => sum + saleCanjeItems(sale).reduce((total, item) => total + item.quantity, 0),
    0,
  );
  const salesByDay = clientSales.reduce<Array<{ day: string; sales: Sale[] }>>((groups, sale) => {
    const day = attendanceDay(sale.date);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.sales.push(sale);
    else groups.push({ day, sales: [sale] });
    return groups;
  }, []);
  const todayKey = attendanceDay(new Date());
  const dayTitle = (day: string) =>
    day === todayKey
      ? "Hoy"
      : new Intl.DateTimeFormat("es-PE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
          .format(new Date(`${day}T12:00:00Z`));

  return (
    <main className="client-page">
      <div className="client-content cp">
        {client ? (
          <>
            <header className="cp-hero" data-testid="client-home">
              <span className="cp-eyebrow">MIS COMPRAS · CAMPAÑA 2026</span>
              <h1>{client.name}</h1>
              <p>
                {market ? `${market.name}${market.district ? ` · ${market.district}` : ""}` : client.code}
              </p>
              <div className="cp-stats">
                <div>
                  <span>Compras</span>
                  <strong>{clientSales.length}</strong>
                </div>
                <div>
                  <span>Total</span>
                  <strong>{formatSoles(totalSoles)}</strong>
                </div>
                <div>
                  <span>Canjes recibidos</span>
                  <strong>{totalCanjeItems.toLocaleString("es-PE")}</strong>
                </div>
              </div>
              <small className="cp-units">{totalUnits.toLocaleString("es-PE")} unidades de panetón en total</small>
            </header>
            {salesByDay.length ? (
              salesByDay.map((group) => (
                <section className="cp-day" key={group.day} aria-label={dayTitle(group.day)}>
                  <h2>{dayTitle(group.day)}</h2>
                  {group.sales.map((sale) => {
                    const items = saleCanjeItems(sale);
                    const receipt = sale.receiptPhoto ? photoImageSource(sale.receiptPhoto) : "";
                    return (
                      <article className="cp-sale" key={sale.id}>
                        <div className="cp-sale-top">
                          <strong>
                            {saleSummaryLabel(sale)}
                            {sale.mix && Object.keys(sale.mix).length === 1 ? ` · ${Object.keys(sale.mix)[0]}` : ""}
                          </strong>
                          <strong>{formatSoles(sale.amountSoles)}</strong>
                        </div>
                        <div className="cp-sale-canje">
                          {items.length ? (
                            <>
                              <span>Recibiste:</span>
                              {items.map((item) => (
                                <span className="cp-chip" key={item.itemId}>
                                  {item.quantity} {redemptionLabel(item.itemId)}
                                </span>
                              ))}
                            </>
                          ) : (
                            <span>{sale.punoWithoutCanje ? "Zona sin canje" : sale.canjeProgram === "SIN_CANJE" ? "Venta sin canjes" : "Sin canje"}</span>
                          )}
                        </div>
                        <div className="cp-sale-foot">
                          <span>{limaTime(sale.date)}</span>
                          {receipt && /^(https?:\/\/|\/)/.test(receipt) ? (
                            <a href={receipt} target="_blank" rel="noreferrer">
                              Ver boleta
                            </a>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </section>
              ))
            ) : (
              <Empty
                title="Aún no hay compras registradas"
                detail="Cuando se registre una compra para tu tienda aparecerá aquí."
              />
            )}
            <section className="cp-profile">
              <h2>Datos de tu tienda</h2>
              <dl>
                <div><dt>Código</dt><dd>{client.code}</dd></div>
                <div><dt>Celular</dt><dd>{client.phone || "No registrado"}</dd></div>
                <div><dt>Mercado</dt><dd>{market?.name || "No identificado"}</dd></div>
                <div><dt>Estado</dt><dd><StatusPill status={client.status} /></dd></div>
              </dl>
            </section>
          </>
        ) : (
          <section className="panel client-unlinked">
            <div className="panel-body">
              <UserRound />
              <h2>Cuenta creada, falta vincular tu tienda</h2>
              <p>
                Tu acceso ya está habilitado, pero el usuario todavía no está
                asociado a un cliente de la campaña. Asocia su ID o código de
                cliente desde la administración.
              </p>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

export default function App() {
  // Catálogo de dinámicas de canje: vuelve a pintar la app cuando se recarga.
  useCanjeCatalog();
  clearTestDataOnce();
  clearCatalogDataOnce();
  keepAnalystUsersOnce();
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    safeStorageGet("bt-theme") === "dark" ? "dark" : "light",
  );
  const [user, setUser] = useState<AppUser | null>(() =>
    readStore<AppUser | null>("bt-session", null),
  );
  const [markets, setMarkets] = useState<Market[]>(() =>
    readStore("bt-markets", []),
  );
  const [users, setUsers] = useState<AppUser[]>(() =>
    readStore("bt-users", []),
  );
  const [clients, setClients] = useState<Client[]>(() =>
    readStore("bt-clients", []),
  );
  const [productPrices, setProductPrices] = useState<ProductPrice[]>(() =>
    readStore(PRODUCT_PRICES_STORE_KEY, []),
  );
  const [categories, setCategories] = useState<Category[]>(() =>
    readStore(CATEGORIES_STORE_KEY, []),
  );
  const [sales, setSales] = useState<Sale[]>(() => readStore("bt-sales", []));
  const [attendance, setAttendance] = useState<Attendance[]>(() =>
    sortNewestByDate(readStore<Attendance[]>("bt-attendance", [])),
  );
  const [inventory, setInventory] = useState<MarketInventory[]>(() =>
    reconcileInventory(
      readStore<MarketInventory[]>("bt-inventory", []),
      readStore<InventoryMovement[]>("bt-inventory-movements", []),
    ),
  );
  const [movements, setMovements] = useState<InventoryMovement[]>(() =>
    readStore("bt-inventory-movements", []),
  );
  const [assignments, setAssignments] = useState<PromoterAssignment[]>(() =>
    readStore("bt-promoter-assignments", []),
  );
  const [closures, setClosures] = useState<SessionClosure[]>(() =>
    readStore("bt-session-closures", []),
  );
  const [referencesReady, setReferencesReady] = useState(false);
  const [cloudReady, setCloudReady] = useState(false);
  const operationalCursorRef = useRef<string | null>(null);
  const [cloudSyncTick, setCloudSyncTick] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [promoterSession, setPromoterSession] = useState({
    marketId: "",
    clientId: "",
  });
  const photoUploadRunning = useRef(false);
  const notify = (message: string, error = false) =>
    setToast({ message, error });
  const photoUploadErrorShown = useRef(false);
  const photoContextRef = useRef({ sales, attendance, clients, markets });
  photoContextRef.current = { sales, attendance, clients, markets };
  // Estado del ciclo de sincronización compartido entre renders: evita que dos
  // ciclos envíen el mismo registro pendiente en paralelo.
  const syncRunningRef = useRef(false);
  const syncRetryRef = useRef(new Map<string, { attempts: number; nextAt: number }>());
  const syncNowRef = useRef<(manual?: boolean) => Promise<void>>(async () => {});
  const pendingSyncRef = useRef({ sales, attendance });
  pendingSyncRef.current = { sales, attendance };
  const applyUploadedPhoto = (upload: PendingPhotoUpload, url: string) => {
    const updatedAt = new Date().toISOString();
    if (upload.entityType === "sale") {
      setSales((current) => {
        const next = current.map((sale) =>
          sale.id === upload.entityId
            ? upload.field === "exchangePhoto"
              ? { ...sale, exchangePhoto: url, updatedAt }
              : { ...sale, receiptPhoto: url, updatedAt }
            : sale,
        );
        writeStore("bt-sales", next);
        return next;
      });
    } else {
      setAttendance((current) => {
        const next = current.map((item) =>
          item.id === upload.entityId
            ? { ...item, photo: url, date: item.date || updatedAt }
            : item,
        );
        writeStore("bt-attendance", next);
        return next;
      });
    }
    // Enlaza la URL en PostgreSQL sin reenviar el registro completo, para no
    // pisar ediciones posteriores ni depender de que siga "pendiente".
    queuePhotoLink({
      entityType: upload.entityType,
      entityId: upload.entityId,
      field: upload.field,
      url,
    });
    setCloudSyncTick((value) => value + 1);
  };
  const flushEvidencePhotos = async () => {
    if (photoUploadRunning.current || !navigator.onLine) return;
    photoUploadRunning.current = true;
    try {
      for (const upload of await pendingPhotoUploads()) {
        try {
          const current = photoContextRef.current;
          const record =
            upload.entityType === "sale"
              ? current.sales.find((item) => item.id === upload.entityId)
              : current.attendance.find((item) => item.id === upload.entityId);
          const client = record
            ? current.clients.find((item) => item.id === record.clientId)
            : undefined;
          const market = record
            ? current.markets.find((item) => item.id === record.marketId)
            : undefined;
          const enrichedUpload = {
            ...upload,
            clientName: upload.clientName || client?.name || client?.code,
            marketName: upload.marketName || market?.name,
            recordType:
              upload.recordType ||
              (upload.entityType === "sale"
                ? "VENTA"
                : `ASISTENCIA ${record && "type" in record ? record.type : ""}`.trim()),
          };
          const saved = await uploadPhoto(enrichedUpload);
          applyUploadedPhoto(enrichedUpload, saved.url);
          await removePhotoUpload(upload.id);
          photoUploadErrorShown.current = false;
        } catch (error) {
          if (!photoUploadErrorShown.current) {
            notify(
              error instanceof Error
                ? `Foto pendiente: ${error.message}`
                : "Foto pendiente: no se pudo subir a DigitalOcean.",
              true,
            );
            photoUploadErrorShown.current = true;
          }
          break;
        }
      }
      await flushPhotoLinks();
    } finally {
      photoUploadRunning.current = false;
    }
  };
  const enqueueEvidencePhoto = (
    file: File,
    entityType: PendingPhotoUpload["entityType"],
    entityId: string,
    field: PendingPhotoUpload["field"],
    context: PhotoUploadContext,
  ) => {
    void queuePhotoUpload(file, entityType, entityId, field, context)
      .then(flushEvidencePhotos)
      .catch(() =>
        notify("No se pudo guardar la foto en la cola del dispositivo.", true),
      );
  };
  useEffect(() => {
    setReferencesReady(true);
  }, []);
  // Los mercados se consultan primero, sin esperar el snapshot operativo completo.
  useEffect(() => {
    if (!referencesReady) return;
    let cancelled = false;
    const refreshVisitCatalog = async () => {
      if (!navigator.onLine) return;
      try {
        const response = await fetch("/api/app-storage/visit-catalog", { cache: "no-store" });
        if (!response.ok) throw new Error("Catálogo de visitas no disponible");
        const payload = (await response.json()) as {
          catalogRevision?: string | null;
          markets?: Market[];
          clients?: Client[];
          assignments?: PromoterAssignment[];
        };
        if (cancelled) return;
        if (payload.catalogRevision) safeStorageSet(CATALOG_REVISION_STORE_KEY, payload.catalogRevision);
        if (Array.isArray(payload.markets)) {
          setMarkets(payload.markets);
          writeStore("bt-markets", payload.markets);
        }
        if (Array.isArray(payload.clients)) {
          setClients(payload.clients);
          writeStore("bt-clients", payload.clients);
        }
        if (Array.isArray(payload.assignments)) {
          setAssignments(payload.assignments);
          writeStore("bt-promoter-assignments", payload.assignments);
        }
      } catch {
        // Conservar los datos locales; reintentar al recuperar conexión.
      }
    };
    void refreshVisitCatalog();
    const retry = () => void refreshVisitCatalog();
    window.addEventListener("online", retry);
    return () => {
      cancelled = true;
      window.removeEventListener("online", retry);
    };
  }, [referencesReady, user?.id]);

  useEffect(() => {
    if (!referencesReady) return;
    let cancelled = false;
    const hydrateCloudStorage = async () => {
      try {
        const response = await fetch(APP_STORAGE_READ);
        if (!response.ok)
          throw new Error("Sincronización inicial no disponible");
        const payload = (await response.json()) as {
          catalogRevision?: string | null;
          syncCursor?: string;
          dataScope?: string | null;
          snapshot?: Partial<CloudSnapshot>;
        };
        if (cancelled || !payload.snapshot) return;
        // Si el servidor envió solo lo que le corresponde a este rol, se quitan del
        // dispositivo los registros ya sincronizados de otros que quedaron de cargas
        // anteriores. Los pendientes de enviar nunca se borran.
        const scopedSnapshot = Boolean(payload.dataScope);
        const keepLocal = <T extends { id: string; status?: string }>(
          local: T[],
          cloud: T[] | undefined,
        ) => {
          if (!scopedSnapshot || !Array.isArray(cloud)) return local;
          const cloudIds = new Set(cloud.map((item) => item.id));
          return local.filter((item) => item.status !== "SINCRONIZADA" || cloudIds.has(item.id));
        };
        if (payload.syncCursor) operationalCursorRef.current = payload.syncCursor;
        if (payload.catalogRevision)
          safeStorageSet(
            CATALOG_REVISION_STORE_KEY,
            payload.catalogRevision,
          );
        const snapshot = payload.snapshot;
        const localUsers = readStore<AppUser[]>("bt-users", []);
        const nextMarkets = Array.isArray(snapshot.markets)
          ? snapshot.markets
          : [];
        const nextUsers = mergeUsersByDni(
          [],
          (Array.isArray(snapshot.users) ? snapshot.users : []).map(
            (cloudUser) => {
              const localUser = localUsers.find(
                (item) =>
                  item.id === cloudUser.id || item.dni === cloudUser.dni,
              );
              return { ...cloudUser, password: localUser?.password };
            },
          ),
        );
        const nextClients = Array.isArray(snapshot.clients)
          ? snapshot.clients
          : [];
        const cloudSales = Array.isArray(snapshot.sales) ? snapshot.sales : [];
        const localSales = keepLocal(readStore<Sale[]>("bt-sales", []), snapshot.sales);
        const nextSales = mergeSales(localSales, cloudSales).map((sale) =>
          enrichSaleMarketLocation(sale, nextMarkets),
        );
        const cloudAttendance = Array.isArray(snapshot.attendance)
          ? snapshot.attendance
          : [];
        const localAttendance = keepLocal(
          readStore<Attendance[]>("bt-attendance", []),
          snapshot.attendance,
        );
        const nextAttendance = mergeAttendance(
          localAttendance,
          cloudAttendance,
        );
        const cloudMovements = Array.isArray(snapshot.movements)
          ? snapshot.movements
          : [];
        const localMovements = keepLocal(
          readStore<InventoryMovement[]>("bt-inventory-movements", []),
          snapshot.movements,
        );
        const nextMovements = mergeMovements(localMovements, cloudMovements);
        const nextInventory = reconcileInventory(
          Array.isArray(snapshot.inventory) ? snapshot.inventory : [],
          nextMovements,
        );
        const nextAssignments = Array.isArray(snapshot.assignments)
          ? snapshot.assignments
          : [];
        const nextClosures = Array.isArray(snapshot.closures)
          ? snapshot.closures
          : [];
        const nextProductPrices = Array.isArray(snapshot.productPrices)
          ? snapshot.productPrices
          : productPrices;
        const nextCategories = Array.isArray(snapshot.categories)
          ? snapshot.categories
          : categories;
        setMarkets(nextMarkets);
        setUsers(nextUsers);
        setClients(nextClients);
        setSales(nextSales);
        setAttendance(nextAttendance);
        setInventory(nextInventory);
        setMovements(nextMovements);
        setAssignments(nextAssignments);
        setClosures(nextClosures);
        setProductPrices(nextProductPrices);
        setCategories(nextCategories);
        writeStore("bt-markets", nextMarkets);
        writeStore("bt-users", nextUsers);
        writeStore("bt-clients", nextClients);
        writeStore("bt-sales", nextSales);
        writeStore("bt-attendance", nextAttendance);
        writeStore("bt-inventory", nextInventory);
        writeStore("bt-inventory-movements", nextMovements);
        writeStore("bt-promoter-assignments", nextAssignments);
        writeStore("bt-session-closures", nextClosures);
        writeStore(PRODUCT_PRICES_STORE_KEY, nextProductPrices);
        writeStore(CATEGORIES_STORE_KEY, nextCategories);
      } catch {
        // La operación continúa en localStorage y se reintentará al volver a estar en línea.
      } finally {
        if (!cancelled) setCloudReady(true);
      }
    };
    void hydrateCloudStorage();
    return () => {
      cancelled = true;
    };
    // Se repite al iniciar sesión: con el pase llegan los datos de ese rol (y en
    // modo bloqueo, la carga sin sesión antes del login no trae datos).
  }, [referencesReady, user?.id]);
  useEffect(() => {
    if (!referencesReady) return;
    let cancelled = false;
    const refreshAssignments = async () => {
      if (!navigator.onLine) return;
      try {
        const response = await fetch(APP_STORAGE_ASSIGNMENTS);
        if (!response.ok) throw new Error("Asignaciones no disponibles");
        const payload = (await response.json()) as {
          assignments?: PromoterAssignment[];
        };
        if (cancelled || !Array.isArray(payload.assignments)) return;
        setAssignments((current) => {
          const next = mergeAssignments(current, payload.assignments || []);
          writeStore("bt-promoter-assignments", next);
          return next;
        });
      } catch {
        // Se conserva la última asignación local válida.
      }
    };
    // Cada 60 s (antes 15 s) y además al volver a la app, para que un cambio
    // de asignación se vea en cuanto el promotor la abre.
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshAssignments();
    };
    void refreshAssignments();
    const interval = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void refreshAssignments();
    }, 60_000);
    window.addEventListener("online", refreshAssignments);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("online", refreshAssignments);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [referencesReady, user?.id]);

  useEffect(() => {
    if (!referencesReady || !user || isPromoterRole(user.role) || user.role === "CLIENTE")
      return;
    let cancelled = false;
    let refreshing = false;
    // La carga inicial ya trajo todo: la primera reconciliación completa
    // espera una hora en lugar de repetirse apenas el admin entra.
    let lastReconciliationAt = Date.now();
    const refreshOperationalSnapshot = async () => {
      if (!navigator.onLine || refreshing || document.visibilityState === "hidden")
        return;
      refreshing = true;
      try {
        const since = operationalCursorRef.current;
        if (!since) return; // Initial full hydration must finish before incremental polling.
        const reconcile = Date.now() - lastReconciliationAt >= 60 * 60 * 1000;
        const response = await fetch(`/api/app-storage/operational-changes?since=${encodeURIComponent(since)}${reconcile ? "&reconcile=1" : ""}`, { cache: "no-store" });
        if (!response.ok) throw new Error("Cambios operativos no disponibles");
        const payload = (await response.json()) as {
          cursor?: string;
          snapshot?: Partial<CloudSnapshot>;
          deleted?: { sales?: string[]; attendance?: string[]; movements?: string[] };
        };
        if (cancelled || !payload.snapshot || !payload.cursor) return;
        const cloudSales = Array.isArray(payload.snapshot.sales)
          ? payload.snapshot.sales
          : [];
        const cloudAttendance = Array.isArray(payload.snapshot.attendance)
          ? payload.snapshot.attendance
          : [];
        const cloudMovements = Array.isArray(payload.snapshot.movements)
          ? payload.snapshot.movements
          : [];

        setSales((current) => {
          const removed = new Set(payload.deleted?.sales || []);
          const next = applyOperationalFeed(current, cloudSales, removed, reconcile, saleFreshness, sortSalesNewest);
          if (next === current || (reconcile && JSON.stringify(next) === JSON.stringify(current))) return current;
          writeStore("bt-sales", next);
          return next;
        });
        if (Array.isArray(payload.snapshot.attendance)) {
          setAttendance((current) => {
            const removed = new Set(payload.deleted?.attendance || []);
            const next = applyOperationalFeed(current, cloudAttendance, removed, reconcile, attendanceFreshness, sortNewestByDate);
            if (next === current || (reconcile && JSON.stringify(next) === JSON.stringify(current))) return current;
            writeStore("bt-attendance", next);
            return next;
          });
        }
        setMovements((current) => {
          const removed = new Set(payload.deleted?.movements || []);
          const next = applyOperationalFeed(current, cloudMovements, removed, reconcile, movementFreshness, sortNewestByDate);
          if (next === current || (reconcile && JSON.stringify(next) === JSON.stringify(current))) return current;
          writeStore("bt-inventory-movements", next);
          return next;
        });
        operationalCursorRef.current = payload.cursor;
        if (reconcile) lastReconciliationAt = Date.now();
      } catch {
        // Conserva la última vista válida; el siguiente ciclo reintentará.
      } finally {
        refreshing = false;
      }
    };

    const onFocus = () => void refreshOperationalSnapshot();
    const onVisibility = () => {
      if (document.visibilityState === "visible")
        void refreshOperationalSnapshot();
    };

    void refreshOperationalSnapshot();
    // Cada 60 s (antes 30 s) mientras la pestaña está visible; al volver a ella se consulta al instante.
    const interval = window.setInterval(refreshOperationalSnapshot, 60_000);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [referencesReady, user?.id, user?.role]);
  // Un único ciclo de sincronización vivo mientras la sesión esté lista.
  // Antes el efecto dependía de [sales, attendance]: cada confirmación o cambio
  // del servidor destruía y recreaba el ciclo, y como la bandera "running" era
  // local, el ciclo nuevo reenviaba el mismo registro mientras el anterior seguía
  // esperando respuesta. Ahora el estado vive en refs y los cambios solo "piden"
  // una sincronización; si ya hay una en curso, no se duplica.
  useEffect(() => {
    if (!cloudReady) return;
    let cancelled = false;
    // Debe superar el statement_timeout del servidor (45 s) más el lock_timeout
    // (8 s): si el celular se rinde antes, reenvía algo que PostgreSQL sigue
    // procesando y genera trabajo duplicado.
    const SYNC_REQUEST_TIMEOUT_MS = 60_000;
    // Espera creciente por registro tras un fallo: 10 s, 30 s, 1 min, 2 min, 5 min.
    const RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 120_000, 300_000];
    const retries = syncRetryRef.current;
    const isDue = (id: string, manual: boolean) =>
      manual || (retries.get(id)?.nextAt ?? 0) <= Date.now();
    const markFailed = (id: string) => {
      const attempts = (retries.get(id)?.attempts ?? 0) + 1;
      const delay = RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)];
      retries.set(id, { attempts, nextAt: Date.now() + delay });
    };
    const markConfirmed = (id: string) => retries.delete(id);

    const syncPendingOperationalRecords = async (manual = false) => {
      let confirmedCount = 0;
      let failedCount = 0;
      if (syncRunningRef.current || cancelled || !navigator.onLine) {
        if (manual) window.dispatchEvent(new CustomEvent("bt-manual-sync-complete", {
          detail: { message: syncRunningRef.current ? "Hay una sincronización en curso. Espera unos segundos." : "Sin conexión o sesión no disponible." },
        }));
        return;
      }
      syncRunningRef.current = true;
      const catalogRevision =
        safeStorageGet(CATALOG_REVISION_STORE_KEY) || undefined;

      const syncOne = async (
        snapshot: Partial<CloudSnapshot>,
      ): Promise<Partial<CloudSnapshot> | null> => {
        // El mismo ID se conserva en los reintentos. Abortar la espera no
        // implica que PostgreSQL haya cancelado una transacción ya iniciada.
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), SYNC_REQUEST_TIMEOUT_MS);
        let response: Response;
        try {
          response = await fetch(APP_STORAGE_SYNC, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              snapshot,
              catalogRevision,
              compactSale: Array.isArray(snapshot.sales) && snapshot.sales.length === 1 && Object.keys(snapshot).length === 1,
              compactAttendance: Array.isArray(snapshot.attendance) && snapshot.attendance.length === 1 && Object.keys(snapshot).length === 1,
            }),
          });
        } finally {
          window.clearTimeout(timeout);
        }
        const payload = (await response.json().catch(() => ({}))) as {
          code?: string;
          message?: string;
          snapshot?: Partial<CloudSnapshot>;
        };
        if (!response.ok) {
          // 409 SYNC_REJECTED: regla de negocio (p. ej. sin stock en el almacén). Reintentar no sirve.
          if (response.status === 409 && payload.code === "SYNC_REJECTED")
            throw new SyncRejectedClientError(payload.message || "El servidor rechazó el registro.");
          throw new Error(payload.message || "No se pudo sincronizar el registro.");
        }
        return payload.snapshot || null;
      };

      // Los rechazados por regla de negocio solo se reintentan a mano ("Sincronizar ahora").
      const rejected = readSyncRejections();
      let rejectedCount = 0;
      const onSyncError = (id: string, error: unknown) => {
        failedCount += 1;
        markFailed(id);
        if (error instanceof SyncRejectedClientError) {
          rejectedCount += 1;
          setSyncRejection(id, error.message);
        }
      };
      try {
        const pendingAttendance = pendingSyncRef.current.attendance
          .filter((item) => item.status !== "SINCRONIZADA" && isDue(item.id, manual) && (manual || !rejected[item.id]))
          .sort(
            (first, second) =>
              new Date(first.date).getTime() - new Date(second.date).getTime(),
          );
        for (const item of pendingAttendance) {
          if (cancelled || !navigator.onLine) break;
          try {
            const snapshot = await syncOne({ attendance: [item] });
            if (!snapshot) throw new Error("PostgreSQL no devolvió snapshot.");
            const confirmed = snapshot.attendance?.find(
              (serverItem) => serverItem.id === item.id,
            );
            if (!confirmed || confirmed.status !== "SINCRONIZADA")
              throw new Error("PostgreSQL no confirmó la marcación.");
            confirmedCount += 1;
            markConfirmed(item.id);
            setSyncRejection(item.id, null);
            setAttendance((current) => {
              // Respuesta compacta: actualizar solo los IDs confirmados.
              // No eliminar otras marcaciones sincronizadas del historial.
              const byId = new Map(current.map((entry) => [entry.id, entry]));
              for (const entry of snapshot.attendance || [])
                byId.set(entry.id, entry);
              const next = sortNewestByDate(Array.from(byId.values()));
              writeStore("bt-attendance", next);
              return next;
            });
          } catch (error) {
            onSyncError(item.id, error);
            console.error(
              `No se pudo sincronizar marcación ${item.id}`,
              error,
            );
          }
        }

        const pendingSales = pendingSyncRef.current.sales.filter(
          (sale) => sale.status !== "SINCRONIZADA" && isDue(sale.id, manual) && (manual || !rejected[sale.id]),
        );
        for (const sale of pendingSales) {
          if (cancelled || !navigator.onLine) break;
          try {
            const snapshot = await syncOne({ sales: [sale] });
            if (!snapshot) throw new Error("PostgreSQL no devolvió snapshot.");
            const confirmed = snapshot.sales?.find(
              (serverSale) => serverSale.id === sale.id,
            );
            if (!confirmed || confirmed.status !== "SINCRONIZADA")
              throw new Error("PostgreSQL no confirmó la venta.");
            confirmedCount += 1;
            markConfirmed(sale.id);
            setSyncRejection(sale.id, null);
            setSales((current) => {
              // Respuesta compacta: confirmar solo el ID enviado, sin
              // convertir otras ventas sincronizadas en pendientes.
              const byId = new Map(current.map((entry) => [entry.id, entry]));
              for (const entry of snapshot.sales || []) byId.set(entry.id, entry);
              const next = Array.from(byId.values()).sort(
                (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
              );
              writeStore("bt-sales", next);
              return next;
            });
          } catch (error) {
            onSyncError(sale.id, error);
            console.error(
              `No se pudo sincronizar venta ${sale.id}`,
              error,
            );
          }
        }
      } finally {
        syncRunningRef.current = false;
        if (manual) {
          const remaining = readStore<Sale[]>("bt-sales", []).filter((entry) => entry.status === "PENDIENTE").length
            + readStore<Attendance[]>("bt-attendance", []).filter((entry) => entry.status === "PENDIENTE").length;
          let message = failedCount || remaining
            ? `${confirmedCount} confirmado(s); ${remaining} registro(s) pendiente(s). No vuelvas a registrarlos. Reintenta sincronizar.`
            : `${confirmedCount} confirmado(s). Sin pendientes locales.`;
          if (rejectedCount)
            message = `${confirmedCount} confirmado(s); ${rejectedCount} rechazado(s) por el servidor. Revisa el motivo en cada venta y avisa a tu supervisor.`;
          if (!remaining && !failedCount && !cancelled) {
            const controller = new AbortController();
            const timer = window.setTimeout(() => controller.abort(), 12_000);
            try {
              // Se envían solo los IDs sincronizados y el servidor responde los
              // que no encuentra (antes se descargaba la base completa).
              const localSales = readStore<Sale[]>("bt-sales", []);
              const localAttendance = readStore<Attendance[]>("bt-attendance", []);
              const response = await fetch(APP_STORAGE_VERIFY_IDS, {
                method: "POST",
                cache: "no-store",
                headers: { "Content-Type": "application/json" },
                signal: controller.signal,
                body: JSON.stringify({
                  sales: localSales.filter((item) => item.status === "SINCRONIZADA").map((item) => item.id),
                  attendance: localAttendance.filter((item) => item.status === "SINCRONIZADA").map((item) => item.id),
                }),
              });
              if (!response.ok) throw new Error("Consulta de historial no disponible");
              const payload = await response.json() as { missing?: { sales?: string[]; attendance?: string[] } };
              if (!Array.isArray(payload.missing?.sales) || !Array.isArray(payload.missing?.attendance))
                throw new Error("Respuesta de historial incompleta");
              const missing = payload.missing.sales.length + payload.missing.attendance.length;
              message = missing
                ? `Atención: ${missing} registro(s) locales no aparecen en el historial del servidor. Contacta al analista; no los vuelvas a crear.`
                : `Historial local contrastado con PostgreSQL: ${localSales.length} ventas y ${localAttendance.length} marcaciones sin faltantes detectados.`;
            } catch {
              message = "Pendientes enviados; no se pudo verificar el historial completo en PostgreSQL. Intenta nuevamente.";
            } finally {
              window.clearTimeout(timer);
            }
          }
          window.dispatchEvent(new CustomEvent("bt-manual-sync-complete", {
            detail: { message },
          }));
        }
      }
    };

    syncNowRef.current = syncPendingOperationalRecords;
    const onManualSync = () => void syncPendingOperationalRecords(true);
    window.addEventListener("bt-manual-sync-request", onManualSync);
    void syncPendingOperationalRecords();
    const interval = window.setInterval(() => void syncPendingOperationalRecords(), 10_000);
    const retry = () => {
      // Al recuperar señal se reintenta de inmediato, sin esperar el backoff.
      retries.clear();
      void syncPendingOperationalRecords();
    };
    window.addEventListener("online", retry);
    return () => {
      cancelled = true;
      syncNowRef.current = async () => {};
      window.clearInterval(interval);
      window.removeEventListener("online", retry);
      window.removeEventListener("bt-manual-sync-request", onManualSync);
    };
  }, [cloudReady]);

  // Un registro nuevo o una foto aplicada pide sincronizar de inmediato sin
  // reiniciar el ciclo. Si ya hay un envío en curso, el siguiente pase lo toma.
  useEffect(() => {
    if (!cloudReady) return;
    const hasPending =
      sales.some((sale) => sale.status !== "SINCRONIZADA") ||
      attendance.some((item) => item.status !== "SINCRONIZADA");
    if (hasPending) void syncNowRef.current();
  }, [cloudReady, sales, attendance, cloudSyncTick]);

  useEffect(() => {
    const retry = () => {
      setCloudSyncTick((value) => value + 1);
      void flushEvidencePhotos();
    };
    void flushEvidencePhotos();
    const interval = window.setInterval(flushEvidencePhotos, 30_000);
    window.addEventListener("online", retry);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", retry);
    };
  }, []);
  useEffect(() => {
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    if (navigator.storage?.persist)
      navigator.storage.persist().catch(() => undefined);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    safeStorageSet("bt-theme", theme);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#0f1726" : "#192d47");
  }, [theme]);
  useEffect(() => {
    if (!markets.length) return;
    setSales((current) => {
      let changed = false;
      const next = current.map((sale) => {
        const enriched = enrichSaleMarketLocation(sale, markets);
        if (enriched !== sale) changed = true;
        return enriched;
      });
      if (!changed) return current;
      writeStore("bt-sales", next);
      return next;
    });
  }, [markets]);
  useEffect(() => {
    writeStore("bt-markets", markets);
  }, [markets]);
  useEffect(() => {
    writeStore("bt-users", users);
  }, [users]);
  useEffect(() => {
    writeStore("bt-clients", clients);
  }, [clients]);
  useEffect(() => {
    writeStore("bt-sales", sales);
  }, [sales]);
  useEffect(() => {
    writeStore("bt-attendance", attendance);
  }, [attendance]);
  useEffect(() => {
    writeStore("bt-inventory", inventory);
  }, [inventory]);
  useEffect(() => {
    writeStore("bt-inventory-movements", movements);
  }, [movements]);
  useEffect(() => {
    writeStore("bt-promoter-assignments", assignments);
  }, [assignments]);
  useEffect(() => {
    writeStore("bt-session-closures", closures);
  }, [closures]);
  const completeLogin = (authenticated: AppUser) => {
    setUser(authenticated);
    setUsers((current) => {
      const next = mergeUsersByDni(current, [authenticated]);
      writeStore("bt-users", next);
      return next;
    });
  };
  const updatePromoterUser = (updated: AppUser) => {
    setUsers((current) => {
      const next = current.map((item) =>
        item.id === updated.id || item.dni === updated.dni
          ? { ...item, ...updated }
          : item,
      );
      writeStore("bt-users", next);
      return next;
    });
    setUser((current) =>
      current && (current.id === updated.id || current.dni === updated.dni)
        ? { ...current, ...updated }
        : current,
    );
  };
  const activeUser = useMemo(() => {
    if (!user) return null;
    const catalogUser = users.find((item) => item.dni === user.dni);
    if (!catalogUser) return user;
    return {
      ...catalogUser,
      password: user.password || catalogUser.password,
    };
  }, [user, users]);
  useEffect(() => {
    if (!activeUser || !isPromoterRole(activeUser.role)) return;
    let cancelled = false;
    let busy = false;
    const refresh = async () => {
      if (cancelled || busy || !navigator.onLine || document.hidden) return;
      busy = true;
      const started = Date.now();
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch("/api/app-storage/promoter/attendance", {
          headers: {
            "x-promoter-dni": activeUser.dni,
            "x-promoter-key": sessionAdminKey(activeUser),
          },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Actualización no disponible");
        const payload = await response.json() as { attendance?: Attendance[] };
        if (cancelled || !Array.isArray(payload.attendance)) return;
        setAttendance((current) => {
          const ownPending = current.filter((item) => item.promoterId === activeUser.id && item.status === "PENDIENTE");
          const others = current.filter((item) => item.promoterId !== activeUser.id);
          const next = sortNewestByDate([...others, ...mergeAttendance(ownPending, payload.attendance!)]);
          if (JSON.stringify(next) !== JSON.stringify(current)) writeStore("bt-attendance", next);
          return next;
        });
        console.info("[Molitalia] attendance refresh ms", Date.now() - started);
      } catch (error) {
        if (!cancelled) console.warn("[Molitalia] attendance refresh failed", Date.now() - started, error);
      } finally {
        window.clearTimeout(timer);
        busy = false;
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 60000);
    const onResume = () => void refresh();
    window.addEventListener("online", onResume);
    document.addEventListener("visibilitychange", onResume);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("online", onResume);
      document.removeEventListener("visibilitychange", onResume);
    };
  }, [activeUser?.id, activeUser?.dni, activeUser?.role, activeUser?.password]);

  const logoutImmediately = () => {
    safeStorageRemove("bt-session");
    writeSessionToken("");
    setPromoterSession({ marketId: "", clientId: "" });
    setUser(null);
  };

  // Sesiones abiertas antes de esta versión: se obtiene el pase en segundo plano
  // con las credenciales ya guardadas en el dispositivo, sin pedir la clave.
  useEffect(() => {
    if (!user?.dni) return;
    let cancelled = false;
    const dni = user.dni;
    // Con pase y huella guardada, la clave en texto plano se borra del
    // dispositivo y del estado de la app (si no, el estado la volvería a escribir).
    const forgetPlainPassword = async (password: string) => {
      if (!readSessionToken()) return;
      if (!hasOfflineVerifier(dni) && password) {
        const session = readStore<AppUser | null>("bt-session", null);
        const base = session?.dni === dni ? session : user;
        if (!(await rememberOfflineLogin(base, password))) return;
      }
      if (cancelled || !removeStoredPassword(dni)) return;
      setOfflineCredential(null);
      const strip = (item: AppUser) => {
        if (item.dni !== dni || !item.password) return item;
        const { password: _password, ...rest } = item;
        return rest;
      };
      setUsers((current) =>
        current.some((item) => item.dni === dni && item.password) ? current.map(strip) : current,
      );
      setUser((current) => (current && current.dni === dni && current.password ? strip(current) : current));
    };
    const acquire = async () => {
      if (cancelled) return;
      const session = readStore<AppUser | null>("bt-session", null);
      const password =
        readOfflineCredential(dni) ||
        (session?.dni === dni ? session.password : undefined) ||
        user.password ||
        "";
      if (readSessionToken()) {
        await forgetPlainPassword(password);
        return;
      }
      if (!password || !navigator.onLine) return;
      try {
        const response = await fetch(APP_STORAGE_LOGIN, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dni, password }),
        });
        const payload = (await response.json().catch(() => ({}))) as { token?: string };
        if (cancelled) return;
        if (response.ok && payload.token) {
          writeSessionToken(payload.token);
          await forgetPlainPassword(password);
        }
        // Clave cambiada o usuario desactivado por un admin: pedir nuevo ingreso.
        else if (response.status === 401)
          window.dispatchEvent(new CustomEvent("bt-session-expired"));
      } catch {
        // Sin señal: se reintenta al recuperar conexión.
      }
    };
    void acquire();
    window.addEventListener("online", acquire);
    return () => {
      cancelled = true;
      window.removeEventListener("online", acquire);
    };
  }, [user?.dni]);

  // Pase vencido o revocado: volver a la pantalla de ingreso. Las ventas y
  // marcaciones pendientes se quedan en el dispositivo y se envían al reingresar.
  const loggedInRef = useRef(false);
  loggedInRef.current = Boolean(user);
  useEffect(() => {
    const onExpired = () => {
      // Se usa el estado en pantalla: si el navegador no pudo guardar la sesión
      // (almacenamiento lleno), igual hay que pedir el reingreso.
      if (!loggedInRef.current && !readStore<AppUser | null>("bt-session", null)) return;
      loggedInRef.current = false;
      safeStorageRemove("bt-session");
      writeSessionToken("");
      setPromoterSession({ marketId: "", clientId: "" });
      setUser(null);
      notify("Tu sesión venció. Ingresa de nuevo con tu DNI y clave; tus registros pendientes se conservan.", true);
    };
    window.addEventListener("bt-session-expired", onExpired);
    return () => window.removeEventListener("bt-session-expired", onExpired);
  }, []);
  return (
    <>
      {activeUser ? (
        <Shell
          user={activeUser}
          logout={logoutImmediately}
          theme={theme}
          toggleTheme={() =>
            setTheme((current) => (current === "dark" ? "light" : "dark"))
          }
        >
          {isPromoterRole(activeUser.role) ? (
            <PromoterApp
              user={activeUser}
              markets={markets}
              clients={clients}
              assignments={assignments}
              productPrices={productPrices}
              sales={sales}
              setSales={setSales}
              attendance={attendance}
              setAttendance={setAttendance}
              inventory={inventory}
              setInventory={setInventory}
              movements={movements}
              setMovements={setMovements}
              notify={notify}
              onSessionSelection={setPromoterSession}
              onUpdateUser={updatePromoterUser}
              onLogout={logoutImmediately}
              enqueueEvidencePhoto={enqueueEvidencePhoto}
            />
          ) : activeUser.role === "CLIENTE" ? (
            <ClientApp
              user={activeUser}
              clients={clients}
              sales={sales}
              markets={markets}
            />
          ) : (
            <AnalystApp
              user={activeUser}
              productPrices={productPrices}
              setProductPrices={setProductPrices}
              categories={categories}
              setCategories={setCategories}
              markets={markets}
              setMarkets={setMarkets}
              users={users}
              setUsers={setUsers}
              clients={clients}
              setClients={setClients}
              sales={sales}
              setSales={setSales}
              attendance={attendance}
              setAttendance={setAttendance}
              inventory={inventory}
              movements={movements}
              assignments={assignments}
              setAssignments={setAssignments}
              setInventory={setInventory}
              setMovements={setMovements}
              closures={closures}
              setClosures={setClosures}
              notify={notify}
            />
          )}
        </Shell>
      ) : referencesReady || users.length ? (
        <Login users={users} onLogin={completeLogin} notify={notify} />
      ) : (
        <main className="login-shell">
          <section className="login-panel">
            <div className="login-card">
              <div className="mobile-logo">
                <Logo />
              </div>
              <div className="login-heading">
                <span className="icon-disc">
                  <RefreshCw />
                </span>
                <div>
                  <h2>Cargando acceso</h2>
                  <p>Estamos conectando con el servidor.</p>
                </div>
              </div>
            </div>
          </section>
        </main>
      )}
      <ToastView toast={toast} clear={() => setToast(null)} />
    </>
  );
}
