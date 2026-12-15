import { google } from "googleapis";
import { PriceFormat, WarehousePriceRow } from "../types";
import { savePriceFormation } from "./price.service";
import { BrandRule, saveBrands } from "./brands.service";
import { ColorRule, saveColors } from "./colors.service";
import { Spreadsheet, SPREADSHEET_IDS, SpreadsheetKey } from "../config/spreadsheets";
import { saveWarehouse } from "./warehouse.service";

const auth = new google.auth.GoogleAuth({
	keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS!,
	scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
});

const sheetsService = google.sheets({ version: "v4", auth });

async function getSheet(source: SpreadsheetKey, range: string) {
	const res = await sheetsService.spreadsheets.values.get({
		spreadsheetId: SPREADSHEET_IDS[source],
		range,
	});

	return res.data.values ?? [];
}

export async function loadPricesFormats() {
	const rows = await getSheet(Spreadsheet.Config,"'Ценообразование'!A:F");

	if (rows.length < 2) return;

  const [, ...data] = rows;

  const map = new Map<string, PriceFormat>();

  for (const row of data) {
    const [
      categoryRaw,
      brandRaw,
      maxRaw,
      wholesalePercentRaw,
      retailPercentRaw,
      keywordsRaw
    ] = row;

    const category = categoryRaw?.trim() || undefined;
    const brand = brandRaw?.trim() || undefined;
    const max = maxRaw ? Number(maxRaw) : undefined;
    const keywords = (keywordsRaw?.trim().split('\n') ?? [])
      .map((k: string) => k.trim())
      .filter((k: string) => k !== '');

    // Ключевые слова выделяют строки в отдельную группу правил (например,
    // временную наценку для новых моделей), чтобы они не смешивались
    // с общими правилами категория+бренд и не задваивали диапазоны.
    const key = [category, brand, ...keywords].filter(Boolean).join("_");

    if (!map.has(key)) {
      map.set(key, {
        category,
        brand,
        ...(keywords.length && { keywords }),
        prices: []
      });
    }

    const priceFormat = map.get(key)!;

    const wholesalePercent = Number(wholesalePercentRaw);
    if (!Number.isNaN(wholesalePercent) && wholesalePercent !== 0) {
      priceFormat.prices.push({
        max,
        type: 'wholesale',
        value: wholesalePercent
      });
    }

    const retailPercent = Number(retailPercentRaw);
    if (!Number.isNaN(retailPercent) && retailPercent !== 0) {
      priceFormat.prices.push({
        max,
        type: 'retail',
        value: retailPercent
      });
    }
  }

  const result = Array.from(map.values());

  try {
    await savePriceFormation(result);
  } catch (error) {
    console.error(error);
  }
}

function splitKeywords(value?: string) {
  return (value?.split("\n") ?? []).map(keyword => keyword.trim()).filter(Boolean);
}

export async function loadBrandsFromConfig() {
  const rows = await getSheet(Spreadsheet.Config, "'Брендообразование'!A:D");

  if (rows.length < 2) return;

  const [, ...data] = rows;

  const parsed: (BrandRule & { order: number })[] = [];

  for (const row of data) {
    const [
      orderRaw,
      brandRaw,
      keywordsRaw,
      clientKeywordsRaw,
    ] = row;

    const brand = brandRaw?.trim() || undefined;
    if (!brand) continue;

    // Number("") === 0, поэтому пустую ячейку нужно отличать от нуля явно.
    const orderTrimmed = orderRaw?.trim() ?? "";
    const order = orderTrimmed === "" ? NaN : Number(orderTrimmed);
    // Строки без числа (или с некорректным числом) уходят в конец,
    // сохраняя между собой исходный порядок из таблицы.
    parsed.push({
      order: Number.isFinite(order) ? order : Number.POSITIVE_INFINITY,
      brand,
      keywords: splitKeywords(keywordsRaw),
      clientKeywords: splitKeywords(clientKeywordsRaw),
    });
  }

  // Сортировка стабильна (ES2019+), поэтому бренды с одинаковым
  // или отсутствующим номером не перемешиваются между собой.
  parsed.sort((a, b) => a.order - b.order);

  await saveBrands(parsed);
}

export async function loadColorsFromConfig() {
  const rows = await getSheet(Spreadsheet.Config, "'Цвета'!A:D");

  if (rows.length < 2) return;

  const [header, ...data] = rows;
  const legacyLayout = header[2]?.trim().toLowerCase() === "модели";

  const result: ColorRule[] = [];

  for (const row of data) {
    const [colorRaw, keywordsRaw, columnC, columnD] = row;
    const modelsRaw = legacyLayout ? columnC : columnD;

    const color = colorRaw?.trim() || undefined;
    if (!color) continue;

    const models = (modelsRaw?.trim().split(/[\n,]/) ?? [])
      .map((m: string) => m.trim())
      .filter((m: string) => m !== '');

    result.push({
      color,
      keywords: splitKeywords(keywordsRaw),
      clientKeywords: splitKeywords(legacyLayout ? undefined : columnC),
      ...(models.length ? { models } : {}),
    });
  }

  await saveColors(result);
}

export async function loadWareHouse(): Promise<WarehousePriceRow[]> {
  const rows = await getSheet(Spreadsheet.Warehouse, "'склад'!A:H");
  const decimal = (cell: unknown) => String(cell ?? "").replace(/\s/g, "").replace(",", ".");
  const quantity = (cell: unknown) => {
    const value = Number(decimal(cell));
    return Number.isFinite(value) ? value : 0;
  };
  return rows
    .filter(row => quantity(row[2]) + quantity(row[5]) > 0)
    .map(row => ({
      name: String(row[0] ?? "").trim(),
      warehouseCostUsd: decimal(row[3]),
      price: decimal(row[4]),
    }));
}

export async function loadWarehouseFromConfig(): Promise<void> {
  const rows = await loadWareHouse();
  await saveWarehouse(rows);
}
