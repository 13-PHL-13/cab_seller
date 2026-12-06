function readCells(text: string, separator: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' && quoted && text[index + 1] === '"') {
      value += char;
      index += 1;
    } else if (char === '"' && (quoted || value === "")) {
      quoted = !quoted;
    } else if (!quoted && (char === separator || char === "\n" || char === "\r")) {
      row.push(value.trim());
      value = "";
      if (char !== separator) {
        if (row.some(Boolean)) rows.push(row);
        row = [];
        if (char === "\r" && text[index + 1] === "\n") index += 1;
      }
    } else value += char;
  }
  if (quoted) throw new Error("В CSV найдена незакрытая кавычка.");
  row.push(value.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

export function readLocalCsv(text: string) {
  const source = text.replace(/^\uFEFF/, "");
  const headerLine = source.trimStart().split(/\r?\n/, 1)[0] ?? "";
  const candidates = [";", "\t", ","].map(separator => ({
    separator, columns: readCells(headerLine, separator)[0]?.length ?? 0,
  }));
  const separator = candidates.sort((a, b) => b.columns - a.columns)[0]?.separator ?? ";";
  const [headers, ...rows] = readCells(source.trimStart(), separator);
  if (!headers || headers.length < 2) throw new Error("В CSV нужны заголовки хотя бы двух столбцов.");
  return { headers, rows };
}

export function localCsvDate(value: string) {
  const dotted = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  const iso = dotted ? [dotted[3], dotted[2], dotted[1]].join("-") : value;
  const timestamp = Date.parse(iso);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === iso ? iso : null;
}
