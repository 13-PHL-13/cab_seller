import { useEffect, useId, useState } from "react";
import { getOzonCategoryAttributes, getOzonCategoryTypes, getWildberriesSubjectCharacteristics,
  searchOzonAttributeValues, searchWildberriesSubjects, type MarketplaceAttribute, type OzonAttributeValue,
  type OzonCategoryType, type ProductPlatform, type PublicationDraft, type WildberriesSubject } from "@/lib/cogs-api";

const emptySize = { techSize: "", wbSize: "", barcodes: "" };
const dimensions = { width: "", height: "", depth: "", weight: "" };
const vats = [["0", "Без НДС"], ["0.05", "5%"], ["0.07", "7%"], ["0.1", "10%"], ["0.2", "20%"], ["0.22", "22%"]];

const idFor = (attribute: MarketplaceAttribute) => Number(attribute.charcID ?? attribute.id);
export const requiredAttribute = (attribute: MarketplaceAttribute) => attribute.required === true || attribute.is_required === true;

function PlatformAttribute({ attribute, draft, platform, storeId, update }: {
  attribute: MarketplaceAttribute; draft: PublicationDraft; platform: ProductPlatform; storeId?: number;
  update: (entry: PublicationDraft["attributes"][number]) => void;
}) {
  const id = idFor(attribute);
  const label = (attribute.name || "Характеристика " + id) + (attribute.unit_name || attribute.unitName ? ", " + (attribute.unit_name || attribute.unitName) : "");
  const inputId = useId();
  const ozon = platform === "ozon";
  const dictionary = ozon && Number(attribute.dictionary_id) > 0;
  const numeric = !ozon && Number(attribute.charcType) === 4;
  const maxCount = Number(ozon ? attribute.max_value_count : attribute.maxCount);
  const multiple = ozon ? attribute.is_collection === true || maxCount > 1 : !numeric && maxCount !== 1;
  const row = draft.attributes.find(item => item.id === id);
  const values = row?.values ?? [];
  const [text, setText] = useState(() => ozon ? values.map(value => value.value).join("\n")
    : Array.isArray(row?.value) ? row.value.join("\n") : String(row?.value ?? ""));
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<OzonAttributeValue[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const fieldName = label + (requiredAttribute(attribute) ? " *" : "");
  const setOzon = (value: NonNullable<PublicationDraft["attributes"][number]["values"]>) => update({
    id, complex_id: Number(attribute.attribute_complex_id ?? attribute.complex_id ?? 0), values: value,
  });
  async function find() {
    if (!draft.categoryId || !draft.typeId || search.trim().length < 2) return;
    setBusy(true); setNotice("");
    try {
      const result = await searchOzonAttributeValues(Number(draft.categoryId), Number(draft.typeId), id, search.trim(), storeId);
      setOptions(result.values);
      if (!result.values.length) setNotice("Значения не найдены.");
    } catch (error) { setNotice(error instanceof Error ? error.message : "Справочник недоступен."); }
    finally { setBusy(false); }
  }
  const change = (input: string) => {
    setText(input);
    const entries = (multiple ? input.split(/\r?\n/) : [input]).map(value => value.trim()).filter(Boolean);
    const limited = maxCount > 0 ? entries.slice(0, maxCount) : entries;
    if (ozon) setOzon(limited.map(value => ({ value })));
    else if (numeric) {
      const number = Number(input.replace(",", "."));
      update({ id, value: input.trim() && Number.isFinite(number) ? number : undefined });
    } else update({ id, value: limited });
  };

  return <div className="field">
    <label htmlFor={inputId}>{fieldName}</label>
    {dictionary ? <>
      <div className="publish-search-row">
        <input id={inputId} className="input" value={search} placeholder="Поиск по справочнику Ozon" onChange={event => setSearch(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void find(); } }} />
        <button type="button" className="btn btn-outline" disabled={busy || search.trim().length < 2} onClick={() => void find()}>Найти</button>
      </div>
      {options.length > 0 && <select className="select" aria-label={"Выбрать " + label} value="" onChange={event => {
        const option = options.find(item => item.id === Number(event.target.value));
        if (!option || values.some(item => item.dictionary_value_id === option.id)) return;
        const next = { dictionary_value_id: option.id, value: option.value };
        if (!multiple || maxCount <= 0 || values.length < maxCount) setOzon(multiple ? [...values, next] : [next]);
      }}><option value="">Выберите значение</option>{options.map(option => <option key={option.id} value={option.id}>{option.value}</option>)}</select>}
      {values.map((value, index) => <div className="header-actions" key={value.dictionary_value_id}>
        <span>{value.value || value.dictionary_value_id}</span>
        <button className="btn btn-outline btn-sm" type="button" aria-label={"Убрать " + (value.value || value.dictionary_value_id)}
          onClick={() => setOzon(values.filter((_, position) => position !== index))}>Убрать</button>
      </div>)}
      {notice && <small role="status">{notice}</small>}
    </> : multiple ? <textarea id={inputId} className="input" rows={2} placeholder="По одному значению на строку" value={text} onChange={event => change(event.target.value)} />
      : <input id={inputId} className="input" inputMode={numeric ? "decimal" : undefined} value={text} onChange={event => change(event.target.value)} />}
  </div>;
}

export default function ProductPlatformFields({ platform, draft, onChange, storeId, onSchema }: {
  platform: ProductPlatform; draft: PublicationDraft; onChange: (draft: PublicationDraft) => void; storeId?: number;
  onSchema?: (schema: MarketplaceAttribute[] | null) => void;
}) {
  const ozon = platform === "ozon";
  const id = useId();
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<OzonCategoryType[]>([]);
  const [subjects, setSubjects] = useState<WildberriesSubject[]>([]);
  const [schema, setSchema] = useState<MarketplaceAttribute[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [schemaError, setSchemaError] = useState("");
  const [schemaAttempt, setSchemaAttempt] = useState(0);
  const { categoryId, typeId } = draft;
  useEffect(() => {
    let active = true;
    setSchema([]); setSchemaError(""); onSchema?.(null);
    if (categoryId && (!ozon || typeId)) {
      const response = ozon ? getOzonCategoryAttributes(Number(categoryId), Number(typeId), storeId).then(result => result.attributes)
        : getWildberriesSubjectCharacteristics(Number(categoryId), storeId).then(result => result.characteristics);
      void response.then(fields => {
        if (!active) return;
        const usable = fields.filter(field => idFor(field) > 0 && (ozon ? idFor(field) !== 8229 : field.charcType !== 0));
        setSchema(usable); onSchema?.(usable);
      }).catch(error => { if (active) setSchemaError(error instanceof Error ? error.message : "Характеристики временно недоступны."); });
    }
    return () => { active = false; };
  }, [categoryId, typeId, ozon, storeId, schemaAttempt, onSchema]);

  async function findCategories() {
    setBusy(true); setNotice("");
    try {
      if (ozon) {
        const result = await getOzonCategoryTypes(storeId);
        setCategories(result.categories);
        if (!result.categories.length) setNotice("Ozon не вернул категории.");
      } else {
        const result = await searchWildberriesSubjects(search.trim(), storeId);
        setSubjects(result.subjects);
        if (!result.subjects.length) setNotice("Предметы не найдены.");
      }
    } catch (error) { setNotice(error instanceof Error ? error.message : "Список категорий временно недоступен."); }
    finally { setBusy(false); }
  }
  function choose(value: string) {
    const category = categories.find(item => item.categoryId + ":" + item.typeId === value);
    const subject = subjects.find(item => String(item.subjectID) === value);
    if (!category && !subject) return;
    onChange({ ...draft, categoryId: String(category?.categoryId ?? subject?.subjectID), typeId: category ? String(category.typeId) : undefined,
      categoryLabel: category?.path ?? subject?.subjectName, attributes: [] });
  }
  const stringField = (label: string, value: string, onValue: (value: string) => void, inputMode?: "numeric" | "decimal") =>
    <label className="field">{label}<input className="input" value={value} inputMode={inputMode} onChange={event => onValue(event.target.value)} /></label>;
  const pack = ozon ? { ...dimensions, vat: "", ...draft.package } : { ...dimensions, ...draft.dimensions, vat: "" };
  const attributeFields = (fields: MarketplaceAttribute[]) => <div className="grid-2-even">{fields.map(attribute => <PlatformAttribute
    key={[categoryId, typeId, idFor(attribute)].join(":")} attribute={attribute} draft={draft} platform={platform} storeId={storeId}
    update={entry => onChange({ ...draft, attributes: [...draft.attributes.filter(item => item.id !== entry.id), entry] })} />)}</div>;
  const categoryValue = ozon ? categoryId && typeId && categoryId + ":" + typeId : categoryId;
  const matches = categories.filter(item => item.path.toLocaleLowerCase("ru").includes(search.trim().toLocaleLowerCase("ru"))).slice(0, 250);
  const selectedVisible = ozon ? matches.some(item => item.categoryId + ":" + item.typeId === categoryValue)
    : subjects.some(item => String(item.subjectID) === categoryValue);
  return <div className="product-platform-fields">
    <div className="field">
      <label htmlFor={id}>{ozon ? "Поиск категории и типа Ozon" : "Поиск предмета ВБ"}</label>
      <div className="publish-search-row"><input id={id} value={search} className="input" onChange={event => setSearch(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); if (ozon || search.trim().length >= 2) void findCategories(); } }} />
        <button className="btn btn-outline" type="button" disabled={busy || !ozon && search.trim().length < 2} onClick={() => void findCategories()}>
          {busy ? "Загружаем…" : ozon ? "Загрузить категории" : "Найти"}
        </button></div>
      <label className="field">{ozon ? "Категория и тип Ozon" : "Предмет ВБ"}
        <select className="select" aria-label={ozon ? "Категория и тип Ozon" : "Предмет ВБ"} value={categoryValue ?? ""} onChange={event => choose(event.target.value)}>
          <option value="" disabled>Выберите из списка</option>
          {categoryValue && !selectedVisible && <option value={categoryValue}>{draft.categoryLabel ?? categoryValue}</option>}
          {ozon ? matches.map(item => <option key={item.categoryId + ":" + item.typeId} value={item.categoryId + ":" + item.typeId}>{item.path}</option>)
            : subjects.map(item => <option key={item.subjectID} value={item.subjectID}>{item.subjectName}{item.parentName ? " · " + item.parentName : ""}</option>)}
        </select>
      </label>
      {notice && <small role="status">{notice}</small>}
    </div>
    <div className="grid-2-even">
      {(["width", "height", "depth", "weight"] as const).map((key, index) => <div key={key}>{stringField(
        index === 3 ? "Вес с упаковкой, " + (ozon ? "г" : "кг") : ["Ширина", "Высота", ozon ? "Глубина" : "Длина"][index] + ", " + (ozon ? "мм" : "см"),
        pack[key], value => onChange(ozon ? { ...draft, package: { ...pack, [key]: value } }
          : { ...draft, dimensions: { ...dimensions, ...draft.dimensions, [key]: value } }), index === 3 && !ozon ? "decimal" : "numeric",
      )}</div>)}
      {ozon && <>
        <label className="field">Ставка НДС<select className="select" aria-label="Ставка НДС" value={pack.vat} onChange={event => onChange({ ...draft, package: { ...pack, vat: event.target.value } })}>
          <option value="">Выберите ставку</option>{vats.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        {stringField("Штрихкод Ozon", draft.barcode ?? "", barcode => onChange({ ...draft, barcode }))}
        {stringField("Зачёркнутая цена, ₽", draft.oldPrice ?? "", oldPrice => onChange({ ...draft, oldPrice }), "decimal")}
        {stringField("Изображение цвета, HTTPS", draft.colorImage ?? "", colorImage => onChange({ ...draft, colorImage }))}
      </>}
    </div>
    {!ozon && <section className="product-platform-fields">
      <h4>Размеры и баркоды ВБ</h4>
      <p className="card-sub">Каждый размер — отдельная строка. Если баркод не указан, ВБ сможет сгенерировать его.</p>
      {(draft.sizes ?? []).map((size, index) => <div key={index} className="grid-2-even">
        {(["techSize", "wbSize", "barcodes"] as const).map((key, fieldIndex) => <div key={key}>{stringField(
          ["Размер продавца", "Российский размер", "Баркоды через запятую"][fieldIndex] + " · " + (index + 1), size[key], value => onChange({ ...draft,
            sizes: (draft.sizes ?? []).map((item, i) => i === index ? { ...item, [key]: value } : item),
          }),
        )}</div>)}
        <button className="btn btn-outline btn-sm" type="button" onClick={() => onChange({ ...draft, sizes: draft.sizes?.filter((_, i) => i !== index) })}>Удалить размер {index + 1}</button>
      </div>)}
      {(draft.sizes?.length ?? 0) < 30 && <div><button className="btn btn-outline" type="button"
        onClick={() => onChange({ ...draft, sizes: [...draft.sizes ?? [], { ...emptySize }] })}>Добавить размер</button></div>}
    </section>}
    {schemaError && <p role="alert">{schemaError} <button type="button" className="btn btn-outline btn-sm" onClick={() => setSchemaAttempt(attempt => attempt + 1)}>Повторить</button></p>}
    {categoryId && !schemaError && <p className="card-sub">Характеристики зависят от выбранной категории. Обязательные поля отмечены звёздочкой.</p>}
    {attributeFields(schema.filter(requiredAttribute))}
    {schema.some(field => !requiredAttribute(field)) && <details><summary>Дополнительные характеристики</summary>{attributeFields(schema.filter(field => !requiredAttribute(field)))}</details>}
  </div>;
}
