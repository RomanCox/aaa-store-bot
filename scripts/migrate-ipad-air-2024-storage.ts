import fs from "node:fs";
import path from "node:path";
import type { CachedProduct } from "../src/types";

// Запуск из корня проекта без --apply только показывает изменения.
const file = path.resolve("data/products-cache.json");
const original = fs.readFileSync(file, "utf8");
const cards: CachedProduct[] = JSON.parse(original);
const originalIds = new Map(cards.map(card => [card, card.id]));
const apply = process.argv.includes("--apply");
const invalidModel = /^(?:Apple\s+)?iPad\s+Air\s+13\s+M2\s+2026\b/i;
const removals = new Set(cards.filter(p =>
  p.brand === "Apple" && p.category === "Планшеты" && invalidModel.test(p.name.trim())
));
const target = /^iPad Air 13 M2 2024 1\s*TB (LTE|Wi-Fi) (Blue|Grey|Purple|Starlight)$/i;
const changes = cards.filter(p =>
  p.brand === "Apple" && p.category === "Планшеты" && p.model === "iPad Air 13" &&
  target.test(p.name.trim()) && !p.attributes?.storage?.trim()
);

for (const card of changes) {
  card.attributes = { ...card.attributes, storage: "1024 GB" };
  console.log(card.id, card.name, card.attributes.country ?? "-", "→", card.attributes.storage);
}
const remaining = cards.filter(card => !removals.has(card));
const changedIds = remaining.filter(card => originalIds.get(card) !== card.id);

function report(applied: boolean) {
  console.log(applied ? "Миграция завершена" : "Предварительный просмотр (без записи)");
  console.log(applied ? "Исправлено карточек:" : "Карточек для исправления:", changes.length);
  console.log(applied ? "Удалено карточек:" : "Карточек для удаления:", removals.size);
  console.log("Изменено ID:", changedIds.length);
  for (const card of changedIds) {
    console.log(originalIds.get(card), "→", card.id, card.name);
  }
  if (removals.size) {
    console.log(applied ? "Удалённые ID:" : "ID для удаления:");
    for (const card of removals) {
      console.log(originalIds.get(card), card.name, card.attributes?.country ?? "-");
    }
  }
}

if (changedIds.length) {
  report(false);
  throw new Error("Изменились ID сохраняемых карточек. Запись кеша отменена.");
}

if ((changes.length || removals.size) && apply) {
  fs.mkdirSync("backups", { recursive: true });
  const backup = path.resolve(`backups/products-cache-ipad-${Date.now()}.json`);
  fs.writeFileSync(backup, original, { flag: "wx" });
  console.log("Резервная копия:", backup);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(remaining, null, 2), { flag: "wx" });
  try {
    if (fs.readFileSync(file, "utf8") !== original) throw new Error("Кеш изменился, запись отменена");
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}
report(apply);
