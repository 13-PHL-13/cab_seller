import { inflateRawSync } from 'node:zlib';

const MAX_ENTRY = 24_000_000;
const decoder = new TextDecoder('utf-8', { fatal: true });

function xlsxEntries(content: Buffer) {
  let end = content.length - 22;
  while (end >= Math.max(0, content.length - 65557) && content.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < Math.max(0, content.length - 65557)) throw new Error('Повреждён архив XLSX.');
  const count = content.readUInt16LE(end + 10);
  let offset = content.readUInt32LE(end + 16);
  const entries = new Map<string, { method: number; size: number; raw: number; start: number }>();
  if (count > 2048) throw new Error('Слишком много файлов внутри отчёта.');
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || content.readUInt32LE(offset) !== 0x02014b50) throw new Error('Повреждён каталог XLSX.');
    const flags = content.readUInt16LE(offset + 8);
    const method = content.readUInt16LE(offset + 10);
    const size = content.readUInt32LE(offset + 20);
    const raw = content.readUInt32LE(offset + 24);
    const nameSize = content.readUInt16LE(offset + 28);
    const local = content.readUInt32LE(offset + 42);
    const name = decoder.decode(content.subarray(offset + 46, offset + 46 + nameSize));
    offset += 46 + nameSize + content.readUInt16LE(offset + 30) + content.readUInt16LE(offset + 32);
    if (!/^xl\/(?:sharedStrings\.xml|worksheets\/sheet\d+\.xml|workbook\.xml|_rels\/workbook\.xml\.rels)$/.test(name)) continue;
    if (flags & 1 || raw > MAX_ENTRY || local + 30 > end || content.readUInt32LE(local) !== 0x04034b50) throw new Error('Лист XLSX защищён, повреждён или слишком велик.');
    const start = local + 30 + content.readUInt16LE(local + 26) + content.readUInt16LE(local + 28);
    if (start + size > end) throw new Error('Повреждён лист XLSX.');
    entries.set(name, { method, size, raw, start });
  }
  return {
    names: [...entries.keys()],
    read(name: string) {
      const entry = entries.get(name);
      if (!entry) return '';
      const compressed = content.subarray(entry.start, entry.start + entry.size);
      const data = entry.method === 0 ? compressed : entry.method === 8
        ? inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY }) : null;
      if (!data || data.length !== entry.raw) throw new Error('Не удалось распаковать лист XLSX.');
      const xml = decoder.decode(data);
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('В XLSX обнаружен неподдерживаемый XML.');
      return xml;
    },
  };
}

function unescapeXml(value: string) {
  const special: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, key: string) => {
    if (!key.startsWith('#')) return special[key] ?? match;
    const cp = key[1] === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
  });
}

const attribute = (tag: string, name: string) => tag.match(new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)')`))?.slice(1).find(value => value !== undefined);
const elements = (xml: string, name: string) => xml.matchAll(new RegExp(
  `<(?:[\\w.-]+:)?${name}(?=\\s|>)([^>]*)(?<!/)>([\\s\\S]*?)<\/(?:[\\w.-]+:)?${name}>`, 'g'));
const richText = (fragment: string) => [...elements(fragment, 't')].map(match => unescapeXml(match[2])).join('');

type Spreadsheet = ReturnType<typeof xlsxEntries>;

function firstSheet(zip: Spreadsheet) {
  const first = zip.read('xl/workbook.xml').match(/<(?:[\w.-]+:)?sheet(?=\s)[^>]+>/)?.[0] ?? '';
  const relationship = attribute(first, 'r:id');
  const target = [...zip.read('xl/_rels/workbook.xml.rels').matchAll(/<(?:[\w.-]+:)?Relationship(?=\s)[^>]+>/g)]
    .map(match => match[0]).find(tag => attribute(tag, 'Id') === relationship);
  const path = target && attribute(target, 'Target');
  return path ? 'xl/' + path.replace(/^\/?xl\//, '').replace(/^\//, '') : 'xl/worksheets/sheet1.xml';
}

function readXlsx(zip: Spreadsheet, name: string) {
  const sheet = zip.read(name);
  if (!sheet) throw new Error('Первый лист отчёта Ozon недоступен.');
  const shared = [...elements(zip.read('xl/sharedStrings.xml'), 'si')].map(match => richText(match[2]));
  return [...elements(sheet, 'row')].map(row => {
    const cells: string[] = [];
    let index = 0;
    const rowCells = row[2].matchAll(/<(?:[\w.-]+:)?c(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?c\s*>)/g);
    for (const [, tag, contents] of rowCells) {
      const address = attribute(tag, 'r');
      const column = address?.match(/^([A-Z]{1,3})[1-9]\d*$/)?.[1];
      if (address !== undefined && column === undefined) continue;
      if (column) {
        index = 0;
        for (const char of column) index = index * 26 + char.charCodeAt(0) - 64;
      } else {
        index++;
      }
      if (index > 160 || contents === undefined) continue;
      const type = attribute(tag, 't');
      const value = elements(contents, 'v').next().value?.[2] ?? '';
      cells[index - 1] = type === 's' ? (value === '' ? '' : shared[Number(value)] ?? '')
        : type === 'inlineStr' ? richText(contents) : unescapeXml(value);
    }
    return cells;
  });
}

function readCsv(text: string) {
  const first = text.slice(0, 8000).split(/\r?\n/, 5).join('\n');
  const delimiter = first.includes(';') ? ';' : first.includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === delimiter) { row.push(cell); cell = ''; }
    else if (!quoted && char === '\n') { rows.push([...row, cell.replace(/\r$/, '')]); row = []; cell = ''; }
    else cell += char;
  }
  if (quoted) throw new Error('Некорректное поле CSV в отчёте Ozon.');
  if (row.length || cell) rows.push([...row, cell]);
  return rows;
}

export function readOzonReportTable(content: Buffer) {
  if (content.subarray(0, 2).toString() !== 'PK') {
    const encoding = content[0] === 0xff && content[1] === 0xfe ? 'utf-16le'
      : content[0] === 0xfe && content[1] === 0xff ? 'utf-16be' : 'utf-8';
    return readCsv(new TextDecoder(encoding, { fatal: true }).decode(content));
  }
  const zip = xlsxEntries(content);
  return readXlsx(zip, firstSheet(zip));
}

const skuHeader = /^(?:(?:(?:ozon|озон) )?sku(?: id| ozon| озон| \(ozon\)| \(озон\))?|артикул (?:ozon|озон)|id товара (?:ozon|озон))$/;
const articleHeader = /^(артикул(?: продавца| товара(?: продавца)?)?|offer[_ ]id)$/;
const normalizedHeader = (value: string) => value.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');

function columns(rows: string[][], amountColumn: RegExp, requireUniqueAmount: boolean) {
  for (let i = 0; i < Math.min(rows.length, 120); i++) {
    const header = rows[i].map(normalizedHeader);
    const sku = header.findIndex(value => skuHeader.test(value));
    const seller = header.findIndex(value => articleHeader.test(value));
    const amounts = header.flatMap((value, index) => amountColumn.test(value) ? [index] : []);
    if (amounts.length && (!requireUniqueAmount || amounts.length === 1) && (sku >= 0 || seller >= 0)) {
      return { sku, seller, amount: amounts[0], name: header.findIndex(x => /^(название|наименование)(?: товара)?$/.test(x)), start: i + 1 };
    }
  }
  return null;
}

function money(value: string | undefined) {
  const clean = (value ?? '').trim().replace(/[\s₽]/g, '').replace(/(?:руб\.?|rub)$/i, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(clean)) return null;
  const numeric = Number(clean);
  return Math.abs(numeric) <= 1e10 ? Math.round(numeric * 100) : null;
}

function* placementTables(content: Buffer) {
  if (content.subarray(0, 2).toString() !== 'PK') {
    yield readOzonReportTable(content);
    return;
  }
  const zip = xlsxEntries(content);
  const first = firstSheet(zip);
  const sheets = [first, ...zip.names.filter(name => name !== first && /^xl\/worksheets\/sheet\d+\.xml$/.test(name))];
  for (const name of sheets) {
    if (zip.names.includes(name)) yield readXlsx(zip, name);
  }
}

export function placementReportColumns(content: Buffer) {
  for (const table of placementTables(content)) {
    for (const row of table.slice(0, 120)) {
      const labels = row.filter(value => {
        const text = normalizedHeader(value);
        return text.length <= 100 && (skuHeader.test(text) ||
          /^(?:артикул|название|наименование|склад|кластер|дата|период|количество|размещение|стоимость|сумма|всего|итого|начислено|начисленная стоимость|плата|к оплате|объем|литр|хранение|литробонусы)(?:$|\s|[(),.])/u.test(text));
      }).map(value => value.trim());
      if (labels.length >= 2 && labels.some(value => skuHeader.test(normalizedHeader(value)) || articleHeader.test(normalizedHeader(value)))) {
        return [...new Set(labels)].slice(0, 24);
      }
    }
  }
  return [];
}

export function inspectOzonRealizationReport(content: Buffer) {
  const headers = [...placementTables(content)].flatMap(table => table.slice(0, 45).flat().map(normalizedHeader));
  return {
    posting: headers.some(value => /^(?:номер отправления|номер заказа|posting[_ ]number)(?:$|[ ,(])/u.test(value)),
    product: headers.some(value => skuHeader.test(value) || articleHeader.test(value)),
    quantity: headers.some(value => /^(?:количество|quantity)(?:$|[ ,(])/u.test(value)),
    saleDate: headers.some(value => /^(?:дата продажи|дата реализации|дата доставки|sale[_ ]date)(?:$|[ ,(])/u.test(value)),
    returnDate: headers.some(value => /^(?:дата возврата|return[_ ]date)(?:$|[ ,(])/u.test(value)),
    operation: headers.some(value => /^(?:тип операции|вид операции|operation[_ ]type|признак продажи|продажа|возврат)(?:$|[ ,(])/u.test(value)),
  };
}

export type OzonTableAmount = { sku: string; sellerSku: string; name: string; amount: number };

export function parseOzonTableAmounts(content: Buffer, kind: 'placement' | 'buyer-price'): OzonTableAmount[] {
  const amountColumn = kind === 'placement'
    ? /^(?:(?:итого )?(?:сумма|стоимость|начисленная стоимость|затраты)(?: за| на)? (?:платн(?:ое|ого) )?размещени[ея](?: товаров)?(?: на складах (?:ozon|озон))?|(?:плата|начислено|к оплате) за размещение)(?:[, (].*)?$/
    : /^цена на сайте(?:[, (].*)?$/;
  let rows: string[][] = [];
  let fields: ReturnType<typeof columns> = null;
  for (const table of kind === 'placement' ? placementTables(content) : [readOzonReportTable(content)]) {
    rows = table;
    fields = columns(rows, amountColumn, kind === 'placement');
    if (fields) break;
  }
  if (!fields) throw new Error('В файле Ozon не найдены столбцы с артикулом и суммой. Проверьте формат отчёта.');
  const result = new Map<string, OzonTableAmount>();
  let recognized = 0;
  let invalid = 0;
  for (const row of rows.slice(fields.start)) {
    const candidateSku = (row[fields.sku] ?? '').trim();
    const sku = /^[1-9]\d{0,18}$/.test(candidateSku) ? candidateSku : '';
    const sellerSku = (row[fields.seller] ?? '').trim();
    if (!sku && (!sellerSku || /^(итого|всего)(?:$|[\s:,.])/i.test(sellerSku))) continue;
    const cents = money(row[fields.amount]);
    if (cents === null) {
      if ((row[fields.amount] ?? '').trim()) invalid++;
      continue;
    }
    recognized++;
    if (kind === 'buyer-price' && cents <= 0) continue;
    const key = sku || sellerSku;
    const previous = result.get(key);
    if (kind === 'buyer-price' && previous && previous.amount !== cents) {
      throw new Error('Ozon вернул разные цены на сайте для одного SKU.');
    }
    result.set(key, { sku, sellerSku, name: (row[fields.name] ?? '').trim(), amount: kind === 'placement' ? (previous?.amount ?? 0) + cents : cents });
  }
  if (!recognized && invalid) throw new Error('В отчёте Ozon не распознаны суммы.');
  return [...result.values()].filter(row => row.amount > 0).map(row => ({ ...row, amount: row.amount / 100 }));
}
