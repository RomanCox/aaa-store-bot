import { CachedProduct, Product, PRODUCT_XLSX_HEADERS, ProductCore, ProductForUI } from "../../types";
import * as XLSX from "xlsx";
import path from "path";
import fs from "fs";
import { TMP_PATH } from "../../constants";

import { getAppleWarehouseKey, withoutRegion } from "./catalog.builder";
import { generateId } from "../products/productId";
import { getProductCacheValues } from "../products/products.service";
import { replaceStorageInName } from "../../utils";

type SiteProduct = ProductCore & { available: boolean };

function siteSku(product: CachedProduct) {
  const { brand, category, model, attributes, id } = product;
  const name = withoutRegion(product.name);
  if (!attributes?.country && name === product.name.trim()) return id;

  // В кеше есть ID двух форматов: с исходным названием (AAA) и без него.
  const input = { brand, category, model, ...attributes };
  if (generateId(input) === id) return generateId({ ...input, country: undefined });
  for (const rawName of [name, product.name, ...product.rawNames.map(withoutRegion)]) {
    for (const storage of [attributes?.storage, undefined]) {
      if (generateId({ ...input, storage, rawName }) === id) {
        return generateId({ ...input, storage, country: undefined, rawName: withoutRegion(rawName) });
      }
    }
  }
  return generateId({ ...input, country: undefined, rawName: name });
}

export function getSiteProducts(prices: ProductForUI[], cache = getProductCacheValues()): SiteProduct[] {
  const visible = new Map(prices.filter(p => !p.hidden && Number(p.price) > 0).map(p => [p.id, p]));
  const groups = new Map<string, { card: CachedProduct; best?: ProductForUI }>();
  for (const card of cache) {
    const key = getAppleWarehouseKey(card);
    if (!key) continue;
    const group = groups.get(key) ?? { card };
    if (!card.attributes?.country && withoutRegion(card.name) === card.name.trim()) group.card = card;
    const price = visible.get(card.id);
    if (price && (!group.best || Number(price.price) < Number(group.best.price))) group.best = price;
    groups.set(key, group);
  }

  return Array.from(groups.values(), ({ card, best }) => ({
    id: siteSku(card),
    name: replaceStorageInName(withoutRegion(card.name)),
    category: best?.category ?? card.category,
    model: best?.model ?? card.model,
    brand: card.brand,
    storage: card.attributes?.storage,
    sim: card.attributes?.sim,
    activated: card.attributes?.activated,
    price: best?.price ?? "0",
    available: Boolean(best),
  }));
}

export function exportToCsv(products: SiteProduct[]) {
  const escape = (v: any) =>
    `"${String(v ?? "").replace(/"/g, '""')}"`;

  const keys = Object.keys(PRODUCT_XLSX_HEADERS) as (keyof ProductCore)[];

  const header = [...keys.map(k => PRODUCT_XLSX_HEADERS[k]), "available"];

  const rows = products.map(p =>
    [...keys.map(k => escape(p[k])), escape(p.available)]
  );

  const csv = [
    header.join(","),
    ...rows.map(r => r.join(","))
  ].join("\n");

  return "\uFEFF" + csv;
}

function productsToXlsxData(products: ProductForUI[]) {
  const headerRow = Object.values(PRODUCT_XLSX_HEADERS);

  const dataRows = products.map(product =>
    Object.keys(PRODUCT_XLSX_HEADERS).map(key => {
      const value = product[key as keyof Product];
      return value ?? "";
    })
  );

  return [headerRow, ...dataRows];
}

export function generateProductsXlsx(
  products: ProductForUI[],
  fileName = "price.xlsx"
): string {
  const sheetData = productsToXlsxData(products);

  const worksheet = XLSX.utils.aoa_to_sheet(sheetData);
  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(workbook, worksheet, "Прайс");

  const filePath = path.join(TMP_PATH, fileName);

  if (!fs.existsSync(TMP_PATH)) {
    fs.mkdirSync(TMP_PATH, { recursive: true });
  }

  XLSX.writeFile(workbook, filePath);

  return filePath;
}