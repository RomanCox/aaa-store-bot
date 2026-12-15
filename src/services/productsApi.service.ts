import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { getClientBrands } from "./brands.service";
import { getClientColors } from "./colors.service";
import { getCatalogProducts } from "./catalog/catalog.builder";
import { getProductFromCacheById } from "./products/products.service";
import {
  extractFlags,
  normalizeProductRegion,
  normalizeProductRegionCodes,
  normalizeStorageForCatalog,
} from "../utils";

const PRODUCTS_PATH = "/api/products/getproducts";
const DICTIONARIES_PATH = "/api/catalog/dictionaries";
const REQUIRED_FILTERS = ["brand", "category", "model"] as const;
const OPTIONAL_FILTERS = ["color", "storage", "sim", "region"] as const;
const FILTERS = new Set<string>([...REQUIRED_FILTERS, ...OPTIONAL_FILTERS]);

function normalizeText(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeStorage(value: string) {
  const terabytes = /^(\d+)\s*TB$/i.exec(value.trim());
  if (terabytes) return `${Number(terabytes[1]) * 1024} GB`;
  return normalizeStorageForCatalog(value) || normalizeText(value);
}

function normalizeSim(value: string) {
  return normalizeText(value).replace(/[\s-]/g, "").split("+").sort().join("+");
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

export function handleProductsApi(request: IncomingMessage, response: ServerResponse) {
  const [path, query] = (request.url ?? "").split(/\?(.*)/s, 2);
  if (path !== PRODUCTS_PATH && path !== DICTIONARIES_PATH) {
    sendJson(response, 404, { error: "not_found" });
    return;
  }
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }

  if (path === DICTIONARIES_PATH) {
    sendJson(response, 200, { brands: getClientBrands(), colors: getClientColors() });
    return;
  }

  const params = new URLSearchParams(query);
  const missing = REQUIRED_FILTERS.filter(key => !params.get(key)?.trim());
  const invalid = [...new Set(params.keys())].filter(key =>
    !FILTERS.has(key) || params.getAll(key).length !== 1 || !params.get(key)?.trim(),
  );
  if (missing.length || invalid.length) {
    sendJson(response, 400, { error: "invalid_filters", missing, invalid });
    return;
  }

  const color = params.get("color");
  const storage = params.get("storage");
  const sim = params.get("sim");
  const region = params.get("region");
  const requestedRegion = region && normalizeProductRegion(region);

  const products = getCatalogProducts({
    role: "retail",
    includeRegionalWarehouseAppleProducts: true,
  }).flatMap(item => {
    const cached = getProductFromCacheById(item.id);
    if (!cached || REQUIRED_FILTERS.some(key =>
      normalizeText(cached[key]) !== normalizeText(params.get(key) ?? ""),
    )) return [];

    const attributes = cached.attributes;
    if (color && normalizeText(attributes?.color ?? "") !== normalizeText(color)) return [];
    if (storage && normalizeStorage(attributes?.storage ?? "") !== normalizeStorage(storage)) return [];
    if (sim && normalizeSim(attributes?.sim ?? "") !== normalizeSim(sim)) return [];

    const cachedRegion = normalizeProductRegion(attributes?.country ?? "");
    const regions = cachedRegion ? [cachedRegion] : [...new Set(
      cached.rawNames.map(name => extractFlags(normalizeProductRegionCodes(name))).filter(Boolean),
    )];
    if (requestedRegion && !regions.includes(requestedRegion)) return [];

    const price = Number(item.price);
    if (!Number.isFinite(price) || price <= 0) return [];
    return [{
      id: item.id,
      brand: cached.brand,
      category: cached.category,
      model: cached.model,
      name: item.name,
      color: attributes?.color,
      storage: attributes?.storage,
      sim: attributes?.sim,
      activated: attributes?.activated,
      regions,
      price,
      currency: "BYN",
    }];
  });

  sendJson(response, 200, { products });
}

export function startProductsApi(portValue: string | undefined) {
  if (!portValue) return;
  const port = Number(portValue);
  if (!/^\d+$/.test(portValue) || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.error("PRODUCTS_API_PORT must be an integer from 1 to 65535");
    return;
  }

  const server = createServer((request, response) => {
    try {
      handleProductsApi(request, response);
    } catch (error) {
      console.error("Products API request failed", error);
      sendJson(response, 500, { error: "internal_error" });
    }
  });
  server.on("error", error => console.error("Products API server failed", error));
  server.listen(port, "127.0.0.1", () => console.log(`Products API listening on 127.0.0.1:${port}`));
}
