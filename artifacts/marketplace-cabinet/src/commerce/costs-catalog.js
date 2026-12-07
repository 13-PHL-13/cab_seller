import { number, round } from "./costs-model.js";

export const costIdentifiers = {
  sku: "Артикул продавца",
  name: "Наименование товара",
  wb: "Код ВБ",
  ozon: "Код Ozon",
};

const normalized = (value) => String(value ?? "").trim().toLocaleLowerCase("ru-RU");

export function costProducts(catalog, scope) {
  return catalog.filter((product) => scope === "all" || product.markets.includes(scope));
}

function matchingCostSkus(catalog, fields) {
  const used = Object.keys(costIdentifiers).filter((key) => normalized(fields[key]));
  const matches = catalog.filter((product) => used.length && used.every((key) => {
    const values = Array.isArray(product[key]) ? product[key] : [product[key]];
    return values.some((value) => normalized(value) === normalized(fields[key]));
  }));
  return [...new Set(matches.map((product) => product.sku))];
}

export function findCostProduct(catalog, fields) {
  const skus = matchingCostSkus(catalog, fields);
  if (skus.length === 1) return skus[0];
  if (skus.length > 1) throw Error("Найдено несколько товаров. Добавьте артикул или код площадки.");
  throw Error("Товар не найден. Проверьте название, артикул и коды.");
}

export function costTemplateRows(catalog) {
  return [
    [...Object.values(costIdentifiers), "Себестоимость"],
    ...catalog.map(({ sku, name, wb, ozon }) => [sku, name, wb[0] ?? "", ozon[0] ?? "", null]),
  ];
}

export function validateCatalogCostImport(rows, catalog, fullCatalog = catalog) {
  const headings = rows[0]?.map(normalized) ?? [];
  const columns = Object.entries(costIdentifiers).map(([key, label]) => [key, headings.indexOf(normalized(label))])
    .filter(([, index]) => index >= 0);
  const amount = headings.indexOf("себестоимость");
  if (amount < 0 || !columns.length || new Set(headings.filter(Boolean)).size !== headings.filter(Boolean).length) {
    throw Error("Нужен столбец «Себестоимость» и хотя бы один столбец с названием, артикулом или кодом товара.");
  }
  if (rows.length > 10001) throw Error("За один раз можно загрузить до 10 000 строк.");
  const seen = new Set();
  const items = [];
  const errors = [];
  for (const [index, row] of rows.slice(1).entries()) {
    if (!String(row[amount] ?? "").trim()) continue;
    const fields = Object.fromEntries(columns.map(([key, column]) => [key, row[column]]));
    try {
      const cost = number(row[amount]);
      if (!Number.isFinite(cost) || cost < 0 || cost > 1e9) throw Error("Укажите себестоимость от 0 до 1 000 000 000 ₽.");
      if (row.some((value, column) => column >= headings.length && normalized(value))) throw Error("В строке есть значения без заголовков.");
      const matches = matchingCostSkus(catalog, fields);
      if (matches.length > 1) throw Error("Найдено несколько товаров. Добавьте артикул или код площадки.");
      const future = matches.length === 0;
      const sku = matches[0] ?? String(fields.sku ?? "").trim();
      if (future && (!sku || sku.length > 160)) throw Error("Товар не найден. Укажите артикул продавца или исправьте поля.");
      if (future && matchingCostSkus(fullCatalog, fields).length) throw Error("Товар есть в каталоге другой площадки. Проверьте область импорта.");
      if (future && ["sku", "wb", "ozon"].some(key => matchingCostSkus(fullCatalog, { [key]: fields[key] }).length)) {
        throw Error("Артикул или код уже есть в каталоге. Проверьте выбранную площадку и остальные поля.");
      }
      const key = normalized(sku);
      if (seen.has(key)) throw Error("Товар повторяется в файле.");
      seen.add(key);
      items.push({ sku, cost: round(cost), ...(future ? { future: true, row: index + 2 } : {}) });
    } catch (error) {
      errors.push({ row: index + 2, sku: fields.sku ?? fields.name, error: error.message });
    }
  }
  if (!items.length && !errors.length) throw Error("Заполните себестоимость хотя бы для одного товара.");
  return { items, errors };
}
