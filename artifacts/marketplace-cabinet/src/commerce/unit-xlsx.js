// Preserved from the approved Dashboard-node-v1 prototype.
// Минимальная XLSX-книга, ZIP без сжатия. Строки хранятся как inlineStr,
// поэтому артикулы с ведущими нулями и строки с '=' не становятся формулами.
const encoder=new TextEncoder();
const xml=s=>String(s??'').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function crc(bytes){let c=0xffffffff;for(const b of bytes){c^=b;for(let j=0;j<8;j++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function column(i){let s='';do{s=String.fromCharCode(65+i%26)+s;i=Math.floor(i/26)-1;}while(i>=0);return s;}
const worksheetNamespace='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationshipNamespace='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
function worksheet({rows,headerRow=1,filterEnd,columns,hiddenColumns}){
 const cells=rows.map((row,i)=>`<row r="${i+1}">${row.map((value,j)=>{
  if(value==null)return '';
  const ref=column(j)+(i+1);
  if(typeof value==='number'&&Number.isFinite(value))return `<c r="${ref}"><v>${value}</v></c>`;
  if(typeof value==='object'&&typeof value.formula==='string')return `<c r="${ref}"><f>${xml(value.formula)}</f></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
 }).join('')}</row>`).join('');
 const filter=columns&&filterEnd>headerRow?`<autoFilter ref="A${headerRow}:${column(columns-1)}${filterEnd}"/>`:'';
 const hidden=hiddenColumns?`<col min="${hiddenColumns[0]}" max="${hiddenColumns[1]}" width="20" hidden="1" customWidth="1"/>`:'';
 return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${worksheetNamespace}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow+1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="5" width="26" customWidth="1"/><col min="6" max="15" width="20" customWidth="1"/>${hidden}</cols><sheetData>${cells}</sheetData>${filter}</worksheet>`;
}

export function xlsxBytes(rows){
 return xlsxWorkbook([{ name:'Юнит-экономика', rows }]);
}

export function xlsxWorkbook(sheets){
 const tabs=sheets.map((sheet,i)=>({id:i+1,name:sheet.name,path:`worksheets/sheet${i+1}.xml`,value:worksheet(sheet)}));
 const files={
  '[Content_Types].xml':`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${tabs.map(tab=>`<Override PartName="/xl/${tab.path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
  '_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  'xl/workbook.xml':`<workbook xmlns="${worksheetNamespace}" xmlns:r="${relationshipNamespace}"><sheets>${tabs.map(tab=>`<sheet name="${xml(tab.name)}" sheetId="${tab.id}" r:id="rId${tab.id}"/>`).join('')}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`,
  'xl/_rels/workbook.xml.rels':`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${tabs.map(tab=>`<Relationship Id="rId${tab.id}" Type="${relationshipNamespace}/worksheet" Target="${tab.path}"/>`).join('')}</Relationships>`,
  ...Object.fromEntries(tabs.map(tab=>['xl/'+tab.path,tab.value])),
 };
 const chunks=[],central=[];let offset=0;
 const header=n=>{const a=new Uint8Array(n);return [a,new DataView(a.buffer)];};
 for(const [name,value] of Object.entries(files)){const path=encoder.encode(name),data=encoder.encode(value),checksum=crc(data),[h,v]=header(30);v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint32(14,checksum,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,path.length,true);chunks.push(h,path,data);
  const [c,w]=header(46);w.setUint32(0,0x02014b50,true);w.setUint16(4,20,true);w.setUint16(6,20,true);w.setUint32(16,checksum,true);w.setUint32(20,data.length,true);w.setUint32(24,data.length,true);w.setUint16(28,path.length,true);w.setUint32(42,offset,true);central.push(c,path);offset+=30+path.length+data.length;
 }
 const filesCount=Object.keys(files).length;
 const centralSize=central.reduce((n,a)=>n+a.length,0),[end,e]=header(22);e.setUint32(0,0x06054b50,true);e.setUint16(8,filesCount,true);e.setUint16(10,filesCount,true);e.setUint32(12,centralSize,true);e.setUint32(16,offset,true);
 const parts=[...chunks,...central,end],result=new Uint8Array(offset+centralSize+22);let pos=0;for(const a of parts){result.set(a,pos);pos+=a.length;}return result;
}
