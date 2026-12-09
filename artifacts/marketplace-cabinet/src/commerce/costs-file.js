// Preserved from the approved Dashboard-node-v1 prototype.
import {parseCsv,validateImport} from './costs-model.js';
const decoder = new TextDecoder('utf-8', { fatal: true });
const damagedWorkbook = () => Error('Не удалось прочитать XLSX. Сохраните файл заново или используйте шаблон.');
function decodeText(bytes) {
  try { return decoder.decode(bytes); }
  catch { throw Error('Файл не содержит текст в кодировке UTF-8. Сохраните его заново.'); }
}
function xml(text) {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(text)) throw damagedWorkbook();
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw damagedWorkbook();
  return doc;
}
function nodes(root,name){return [...root.getElementsByTagNameNS('*',name)];}
async function zipEntries(buffer){
 const view = new DataView(buffer), bytes = new Uint8Array(buffer), entries = new Map();
 let end = -1;
 if (bytes.length < 22 || view.getUint32(0, true) !== 0x04034b50) throw damagedWorkbook();
 for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
   if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) {
     end = i;
     break;
   }
 }
 if (end < 0 || view.getUint32(end + 4, true) !== 0) throw damagedWorkbook();
 const count = view.getUint16(end + 10, true);
 const startOfDirectory = view.getUint32(end + 16, true), directorySize = view.getUint32(end + 12, true);
 if (!count || count > 2000 || count !== view.getUint16(end + 8, true) || startOfDirectory + directorySize !== end)
   throw damagedWorkbook();
 let position = startOfDirectory, total = 0;
 for (let i = 0; i < count; i++) {
   if (position + 46 > end || view.getUint32(position, true) !== 0x02014b50) throw damagedWorkbook();
   const flags = view.getUint16(position + 8, true), method = view.getUint16(position + 10, true);
   const size = view.getUint32(position + 20, true), rawSize = view.getUint32(position + 24, true);
   const nameLength = view.getUint16(position + 28, true), offset = view.getUint32(position + 42, true);
   const nameEnd = position + 46 + nameLength;
   const next = nameEnd + view.getUint16(position + 30, true) + view.getUint16(position + 32, true);
   if (!nameLength || next > end || offset + 30 > startOfDirectory || view.getUint32(offset, true) !== 0x04034b50)
     throw damagedWorkbook();
   const name = decodeText(bytes.subarray(position + 46, nameEnd));
   const localNameLength = view.getUint16(offset + 26, true);
   const start = offset + 30 + localNameLength + view.getUint16(offset + 28, true);
   total += rawSize;
   if (rawSize > 8e6 || total > 24e6 || flags & 1) throw Error('Файл слишком большой или защищён паролем.');
   if (start + size > startOfDirectory || (method !== 0 && method !== 8) ||
       view.getUint16(offset + 8, true) !== method || view.getUint16(offset + 6, true) !== flags ||
       decodeText(bytes.subarray(offset + 30, offset + 30 + localNameLength)) !== name ||
       entries.has(name) || name.startsWith('/') || /[\\:\x00-\x1f]/.test(name) ||
       name.split('/').some(part => part === '.' || part === '..')) throw damagedWorkbook();
   if (/(?:^|\/)(?:externalLinks|embeddings|activeX)(?:\/|$)|vbaProject\.bin$/i.test(name))
     throw Error('Сохраните книгу XLSX без макросов, внешних ссылок и вложенных объектов.');
   entries.set(name, { method, rawSize, start, size });
   position = next;
 }
 if (position !== end) throw damagedWorkbook();
 return async name=>{
  const e = entries.get(name);
  if (!e) return null;
  const packed = bytes.subarray(e.start, e.start + e.size);
  let raw;
  if(e.method===0)raw=packed;else if(e.method===8){const reader=new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(),chunks=[];let length=0;while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>e.rawSize){await reader.cancel();throw Error('Слишком большой лист Excel.');}chunks.push(value);}raw=new Uint8Array(length);let i=0;for(const chunk of chunks){raw.set(chunk,i);i+=chunk.length;}}else throw Error('Неподдерживаемое сжатие Excel-файла.');
  if(raw.length!==e.rawSize)throw Error('Excel-файл повреждён.');return decodeText(raw);
 };
}
export async function readTabularFile(file){
 if(file.size>5e6)throw Error('Размер файла — до 5 МБ.');
 if (/\.csv$/i.test(file.name)) {
   const text = decodeText(await file.arrayBuffer());
   if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw Error('Выберите текстовый CSV по шаблону.');
   return parseCsv(text);
 }
 if(!/\.xlsx$/i.test(file.name))throw Error('Выберите XLSX или CSV. Старый формат XLS сохраните в XLSX.');
 const read=await zipEntries(await file.arrayBuffer()),bookText=await read('xl/workbook.xml'),relText=await read('xl/_rels/workbook.xml.rels');
 const contentTypes = await read('[Content_Types].xml');
 if (!bookText || !relText || !contentTypes || !nodes(xml(contentTypes), 'Override').some(node =>
   node.getAttribute('PartName') === '/xl/workbook.xml' &&
   node.getAttribute('ContentType') === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'))
   throw Error('В файле нет книги XLSX.');
 const book=xml(bookText),first=nodes(book,'sheet')[0],rid=first?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id'),rel=nodes(xml(relText),'Relationship').find(r=>r.getAttribute('Id')===rid);
 const target=rel?.getAttribute('Target');if(!target||rel?.getAttribute('TargetMode')==='External'||!/^\/?(?:xl\/)?worksheets\/[\w.-]+\.xml$/.test(target))throw Error('Не удалось прочитать первый лист Excel.');
 const sheetText=await read(target.startsWith('/')?target.slice(1):target.startsWith('xl/')?target:'xl/'+target);if(!sheetText)throw Error('Первый лист Excel отсутствует.');
 const sharedText=await read('xl/sharedStrings.xml'),shared=sharedText?nodes(xml(sharedText),'si').map(s=>nodes(s,'t').map(n=>n.textContent).join('')):[];
 const rows=nodes(xml(sheetText),'row').map(row=>{
  const cells=[];for(const cell of nodes(row,'c')){
   const ref=cell.getAttribute('r')||'',column=ref.match(/^[A-Z]+/)?.[0];if(!column)continue;
   const index=[...column].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1;
   let value=cell.getAttribute('t')==='s'?shared[Number(nodes(cell,'v')[0]?.textContent)]:cell.getAttribute('t')==='inlineStr'?nodes(cell,'t').map(t=>t.textContent).join(''):nodes(cell,'v')[0]?.textContent||'';
   if(nodes(cell,'f').length)throw Error('В загружаемом файле должны быть готовые значения, а не формулы. Вставьте их как значения.');
   if(index>20&&value)throw Error('Используйте файл с двумя столбцами по образцу.');if(index<=20)cells[index]=value;
  }return Array.from(cells,v=>v??'');
 }).filter(row=>row.some(v=>String(v).trim()));
 return rows;
}
export async function readCostFile(file){return validateImport(await readTabularFile(file));}
