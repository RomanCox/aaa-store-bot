import fs from "fs";
import { BRANDS_PATH } from "../constants";
import { writeJsonFileAtomic } from "../utils";

export type BrandRule = {
  brand: string;
  keywords: string[];
  clientKeywords: string[];
};

let brands = new Map<string, Omit<BrandRule, "brand">>();

export function loadBrandsFromFile() {
  if (fs.existsSync(BRANDS_PATH)) {
    const data: Record<string, string[] | Omit<BrandRule, "brand">> =
      JSON.parse(fs.readFileSync(BRANDS_PATH, 'utf-8'));
    brands = new Map(Object.entries(data).map(([brand, value]) => [
      brand, Array.isArray(value) ? { keywords: value, clientKeywords: [] } : value,
    ]));
  }
}

export async function saveBrands(update: BrandRule[]) {
  const next = new Map(update.map(({ brand, keywords, clientKeywords }) => [
    brand, { keywords, clientKeywords },
  ]));
  writeJsonFileAtomic(BRANDS_PATH, Object.fromEntries(next));
  brands = next;
}

export function resolveBrandFromName(name: string): string | undefined {
  if (!name || !name.trim()) return undefined;

  const normalized = name
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

  // Диск с игрой всегда маркируется как "📀(...)" в начале названия — это Sony
  // независимо от того, что идёт дальше (без пробела после эмодзи стандартный
  // разбор по ключевым словам не срабатывает).
  if (normalized.startsWith('📀')) {
    return 'Sony';
  }

  for (const [brand, { keywords: keyWords }] of brands) {
    for (const kw of keyWords) {
      const lowerKw = kw.toLowerCase();
      const escapedKw = lowerKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(`^${escapedKw}(\\s|$)`, 'u');

      if (pattern.test(normalized)) {
        return brand;
      }
    }
  }

  return undefined;
}

export function brandsFromConfig() {
  return Array.from(brands.keys());
}

// Копия текущего конфига брендов (с сохранением порядка) — для сравнения до/после обновления.
export function getBrandsConfig(): Record<string, string[]> {
  return Object.fromEntries(
    Array.from(brands, ([brand, { keywords }]) => [brand, [...keywords]])
  );
}

export function getClientBrands() {
  return Array.from(brands, ([brand, { clientKeywords }]) => ({ brand, clientKeywords }));
}

export function extractBrandFromStart(name: string): {
  brand?: string;
  nameWithoutBrand: string;
} {
  const original = name.trimStart();
  const lower = original.toLowerCase();

  let matchedBrand: string | undefined;
  let matchedLength = 0;

  for (const [brand, { keywords: keyWords }] of brands) {
    for (const keyWord of keyWords) {
      const key = keyWord.toLowerCase();
      const nextChar = lower.charAt(key.length);

      // Ключевое слово должно совпадать с началом строки целиком (за ним пробел или конец строки),
      // иначе "SE"/"Mac" ложно матчатся на "Sensor"/"Machine" и т.п.
      if (
        lower.startsWith(key) &&
        (nextChar === "" || /\s/.test(nextChar)) &&
        key.length > matchedLength
      ) {
        matchedBrand = brand;
        matchedLength = key.length;
      }
    }
  }

  if (!matchedBrand) {
    return {
      brand: undefined,
      nameWithoutBrand: original,
    };
  }

  // обрезаем бренд + пробел после него
  const nameWithoutBrand = original.slice(matchedLength).trimStart();

  return {
    brand: matchedBrand,
    nameWithoutBrand,
  };
}
