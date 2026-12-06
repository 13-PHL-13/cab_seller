import { useEffect, useState } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";
import { getStoreCatalog, listCogsProducts } from "@/lib/cogs-api";
import { money, moscowDate } from "@/lib/dashboard-model";
import { promotionThreshold } from "@/lib/seller-scenarios";

type Product = { id: string; sku: string | null; name: string | null; stock?: number | null;
  price: number | null; currentPrice?: number | null; limit: number | null };
type Shop = { id: number; marketplace: string; name: string };
type SaleLine = { status: string; sku: string; sellerSku: string; units: number; amount: number | null };
type Sales = { shops: { id: number; sourceFrom?: string; error?: string; sync?: { stale: boolean };
  sources: { error?: string; lines: SaleLine[] }[] }[] };
const day = 86_400_000;
const numeric = (value: string) => value.trim() ? Number(value) : NaN;
const shown = (value: number | null | undefined) => value == null ? "" : String(value);

export default function PromotionThreshold({ shop, products, stale }: { shop: Shop; products: Product[]; stale: boolean }) {
  const [productId, setProductId] = useState("");
  const [search, setSearch] = useState("");
  const product = products.find(item => item.id === productId);
  const matching = products.filter(item => item === product ||
    `${item.sku ?? ""} ${item.name ?? ""} ${item.id}`.toLocaleLowerCase("ru").includes(search.trim().toLocaleLowerCase("ru")));
  return <details className="section-data-action">
    <summary>Окупится ли скидка</summary>
    <p className="card-sub">{shop.marketplace === "ozon" ? "Ozon" : "ВБ"} · {shop.name} · расчёт перед участием в акции</p>
    <div className="form-grid">
      <label className="form-field">Поиск товара акции<input type="search" className="input" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <label className="form-field">Товар для расчёта<select className="select" value={productId} onChange={e => setProductId(e.target.value)}>
        <option value="">Выберите товар</option>
        {(product && !matching.slice(0, 100).includes(product) ? [product, ...matching.slice(0, 99)] : matching.slice(0, 100)).map(item =>
          <option key={item.id} value={item.id}>{item.name || item.id}{item.sku && " · " + item.sku}</option>)}
      </select></label>
    </div>
    {matching.length > 100 && <p className="card-sub">Уточните название или артикул.</p>}
    {product && <PromotionInputs key={product.id} product={product} shop={shop} stale={stale} />}
  </details>;
}

function PromotionInputs({ product, shop, stale }: { product: Product; shop: Shop; stale: boolean }) {
  const [inputs, setInputs] = useState({
    units: "", price: shown(product.currentPrice), actionPrice: shown(product.price ?? product.limit),
    cost: "", regularCharges: "", actionCharges: "",
  });
  const [history, setHistory] = useState("");
  const [costSource, setCostSource] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const today = Date.parse(moscowDate());
    const from = new Date(today - 14 * day).toISOString().slice(0, 10);
    const to = new Date(today - day).toISOString().slice(0, 10);
    const query = new URLSearchParams({ from, to, marketplace: shop.marketplace, storeId: String(shop.id) });
    setHistory("Проверяем количество по данным магазина…");
    void workspaceRequest<Sales>("/api/marketplace/sales?" + query, { signal: controller.signal }).then(report => {
      if (controller.signal.aborted) return;
      const store = report.shops.find(item => item.id === shop.id);
      if (!store || !store.sourceFrom || store.sourceFrom > from || store.error || store.sync?.stale ||
          !store.sources.length || store.sources.some(source => source.error)) {
        setHistory("Покрытие периода не подтверждено. Укажите количество за сопоставимый период.");
        return;
      }
      const lines = store.sources.flatMap(source => source.lines).filter(line =>
        line.status === (shop.marketplace === "ozon" ? "delivered" : "wb_buyout") &&
        (line.sku === product.id || (!!product.sku && line.sellerSku === product.sku)) && line.units > 0);
      const units = lines.reduce((sum, line) => sum + line.units, 0);
      setInputs(current => ({ ...current, units: current.units || shown(units) }));
      setHistory(`${from} — ${to} · ${shop.marketplace === "ozon" ? "доставлено по данным отправлений" : "выкупы по данным ВБ"} · ${units} шт.`);
    }).catch(() => {
      if (!controller.signal.aborted) setHistory("История заказов недоступна. Можно ввести сравнимое количество вручную.");
    });
    void getStoreCatalog(controller.signal, false, false, true).then(async catalog => {
      const card = catalog.cards.find(item => item.storeId === shop.id &&
        (item.externalId === product.id || (!!product.sku && item.sellerSku === product.sku)));
      if (!card?.productId || controller.signal.aborted) return;
      const existing = (await listCogsProducts()).find(item => item.id === card.productId);
      if (controller.signal.aborted || !existing || Number(existing.unitCost) <= 0) return;
      setInputs(current => ({ ...current, cost: current.cost || existing.unitCost }));
      setCostSource("Подставлена себестоимость связанной карточки. Сверьте её с затратами этого магазина.");
    }).catch(() => undefined);
    return () => controller.abort();
  }, [product.id, product.sku, shop.id, shop.marketplace]);
  const result = promotionThreshold(numeric(inputs.units), numeric(inputs.price), numeric(inputs.actionPrice),
    numeric(inputs.cost), numeric(inputs.regularCharges), numeric(inputs.actionCharges));
  const fields = [
    ["units", "Выкупы или доставленные товары за сопоставимый период, шт."], ["price", "Цена продавца вне акции, ₽"],
    ["actionPrice", "Цена продавца в акции, ₽"], ["cost", "Себестоимость за единицу, ₽"],
    ["regularCharges", "Переменные расходы вне акции на единицу, ₽"], ["actionCharges", "Переменные расходы в акции на единицу, ₽"],
  ] as const;
  return <>
    <p className="card-sub">{history}</p>
    <div className="form-grid">
      {fields.map(([key, label]) => <label className="form-field" key={key}>{label}
        <input className="input" type="number" min={key === "units" ? 1 : 0} step={key === "units" ? 1 : "0.01"}
          value={inputs[key]} onChange={e => setInputs(current => ({ ...current, [key]: e.target.value }))} />
      </label>)}
    </div>
    <p className="card-sub">{costSource && costSource + " "}Расходы на единицу включают выбранные комиссию, логистику и рекламу. При подтверждённом отсутствии расхода укажите 0. Итог является сценарием по введённым ценам и расходам.</p>
    {result && <div className="section-data-action" role="status">
      <p>После переменных расходов и себестоимости · {money(result.regular)} вне акции · {money(result.action)} в акции за единицу.</p>
      {result.required === null ? <p>{result.regular <= 0 ? "Вне акции нет положительного результата для сравнения."
        : "При такой цене каждая продажа в акции приносит нулевой или отрицательный результат. Дополнительные продажи не окупят скидку."}</p>
        : <><p><strong>{result.required} шт. для прежнего результата</strong> {result.change! > 0
          ? `· на ${result.change!.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}% больше` : "· рост числа выкупов не нужен"}.</p>
          <p>{stale || product.stock == null ? "Остаток пока не подтверждён."
            : product.stock < result.required ? `Подтверждённого остатка ${product.stock} шт. не хватит для такого объёма.`
              : `Доступный остаток ${product.stock} шт.`}</p></>}
    </div>}
  </>;
}
