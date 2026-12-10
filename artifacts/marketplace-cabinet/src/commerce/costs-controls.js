import { costIdentifiers } from "./costs-catalog.js";
import { effectiveCost } from "./costs-model.js";
import { xlsxBytes } from "./unit-xlsx.js";

const diagrams = {
  minimum: [["Себестоимость", "Затраты на единицу"], ["Нетто-коэффициент", "Выплаты ÷ выручка"], ["Минимальная цена", "Себестоимость с прибылью ÷ коэффициент"]],
  upload: [["Файл", "Скачайте шаблон и заполните себестоимость за единицу"], ["Проверка", "Сверьте артикула и исправьте ошибки по строкам"], ["Сохранение", "Подтвердите проверенные значения для выбранной области"]],
  manual: [["Закупка и расходы", "Суммы на всю поставку"], ["Себестоимость за единицу", "Закупка + доля расходов"], ["Минимальная цена", "Сохранённая себестоимость и доля выплат"]],
};

export function costDiagram(tab, escape) {
  return '<ol class="cost-flow" aria-label="' + (tab === 'upload' ? 'Шаги загрузки себестоимости' : 'Как рассчитывается минимальная цена') + '">' +
    diagrams[tab].map(([title, detail]) => '<li><strong>' + escape(title) + '</strong><span>' + escape(detail) + '</span></li>').join('') + '</ol>';
}

export function costLabel(product) {
  return [product.name, product.sku, product.wb.join(" / "), product.ozon.join(" / ")].filter(Boolean).join(" · ");
}

export function costDatalist(catalog, escape) {
  const bySku = new Map(catalog.map((row) => [row.sku, row]));
  return '<datalist id="cost-catalog-options">' + [...bySku.values()].map((product) =>
    '<option value="' + escape(product.sku) + '" label="' + escape(costLabel(product)) + '"></option>',
  ).join('') + '</datalist>';
}

export function missingCostProducts(catalog, records, scope) {
  return catalog.filter((product) => {
    if (scope !== "all" || !product.markets.length) return !effectiveCost(records, product.sku, scope);
    return product.markets.some((market) => !effectiveCost(records, product.sku, market));
  });
}

export function directCostForm(catalog, escape, format, records, scope) {
  const missing = new Map(missingCostProducts(catalog, records, scope).map((p) => [p.sku, p]));
  const saved = new Map(records.filter((r) => r.scope === scope || r.scope === "all")
    .map((r) => [r.sku, effectiveCost(records, r.sku, scope)]));
  return '<section class="cost-panel" id="cost-entry"><h2>Изменить себестоимость одного товара</h2>' +
    '<p class="cost-hint">Выберите товар, сверьте сохранённую сумму и укажите новую. Изменение запишется в выбранную область.</p>' +
    '<form id="cost-direct-form" class="cost-entry-form"><label>Найти по<select name="key">' +
    Object.entries(costIdentifiers).map(([key, label]) => '<option value="' + key + '">' + escape(label) + '</option>').join('') +
    '</select></label><label>Товар<input name="identifier" maxlength="250" required list="cost-catalog-options"></label>' +
    '<label>Новая себестоимость за единицу, ₽<input name="amount" required type="number" min="0" max="1000000000" step="0.01" aria-describedby="cost-current-value"></label>' +
    '<button type="submit" class="cost-primary">Сохранить себестоимость</button><p id="cost-current-value" class="cost-hint" role="status"></p></form>' +
    Object.keys(costIdentifiers).filter((key) => key !== "sku").map((key) =>
      '<datalist id="cost-options-' + key + '">' + catalog.flatMap(product =>
        [product[key]].flat().filter(Boolean).map(value =>
          '<option value="' + escape(value) + '" label="' + escape(costLabel(product)) + '"></option>',
        ),
      ).join('') + '</datalist>',
    ).join('') +
    '<details class="cost-missing" id="cost-missing"' + (missing.size ? ' open' : '') + '><summary>Товары без себестоимости · ' + missing.size + '</summary>' +
    (!catalog.length ? '<p>Каталог пока пуст. Загрузите товары, чтобы увидеть список.</p>' :
      !missing.size ? '<p>У всех товаров выбранной области есть себестоимость.</p>' :
      '<form id="cost-copy-form"><div class="cost-entry-form"><label>Скопировать себестоимость товара<select name="source" required><option value="">Выберите товар</option>' +
      [...saved.values()].map((record) => '<option value="' + escape(record.sku) + '">' + escape(record.sku) + ' · ' + format(record.cost) + '</option>').join('') +
      '</select></label><button type="submit" class="cost-secondary">Скопировать в выбранные товары</button></div>' +
      '<div class="cost-missing-list">' + [...missing.values()].map((product) =>
        '<label><input type="checkbox" name="target" value="' + escape(product.sku) + '"> ' + escape(costLabel(product)) + '</label>',
      ).join('') + '</div></form>') + '</details></section>';
}

export function minimumPriceDates(from, days, now = Date.now()) {
  const start = from || new Date(now + 5 * 3600000).toISOString().slice(0, 10);
  const end = new Date(Date.parse(start + "T00:00:00Z") + (days - 1) * 86400000);
  return { from: start, to: end.toISOString().slice(0, 10) };
}

export function downloadCostTemplate(rows, name, separateTab = false) {
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const url = URL.createObjectURL(new Blob([xlsxBytes(rows)], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.target = "_blank";
  link.rel = "noopener";
  if (separateTab) {
    const tab = window.open("", "_blank");
    if (tab) {
      tab.opener = null;
      tab.document.title = name;
      const main = tab.document.createElement("main");
      main.style.cssText = "max-width:36rem;margin:4rem auto;padding:1rem;font:1rem system-ui;color:#18352a";
      const heading = tab.document.createElement("h1");
      heading.textContent = name;
      const note = tab.document.createElement("p");
      note.textContent = "Заполните таблицу и вернитесь во вкладку «Себестоимость и минимальные цены» для загрузки.";
      const download = tab.document.adoptNode(link);
      download.target = "_self";
      download.textContent = "Скачать XLSX";
      main.append(heading, note, download);
      tab.document.body.append(main);
      tab.addEventListener("pagehide", () => URL.revokeObjectURL(url), { once: true });
      download.click();
      return;
    }
  }
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}


export function minimumPriceMonth(year, month) {
  const from = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const to = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
  return { from, to };
}
