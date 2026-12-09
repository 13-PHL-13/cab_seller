export type LabelFormat = "CODE128" | "EAN13" | "CODE39";

const code128 = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 " +
  "112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 " +
  "311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 " +
  "112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 " +
  "313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 " +
  "314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 " +
  "122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 " +
  "124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 " +
  "114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112"
).split(" ");

const code39Chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*";
const code39Patterns = [
  0x034,0x121,0x061,0x160,0x031,0x130,0x070,0x025,0x124,0x064,
  0x109,0x049,0x148,0x019,0x118,0x058,0x00d,0x10c,0x04c,0x01c,
  0x103,0x043,0x142,0x013,0x112,0x052,0x007,0x106,0x046,0x016,
  0x181,0x0c1,0x1c0,0x091,0x190,0x0d0,0x085,0x184,0x0c4,0x0a8,
  0x0a2,0x08a,0x02a,0x094,
];
const leftEAN = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const parityEAN = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
const reverse = (pattern: string) => [...pattern].reverse().join("");
const invert = (pattern: string) => pattern.replace(/[01]/g, bit => bit === "1" ? "0" : "1");
const modules = (widths: string) => [...widths].map((width, index) => (index % 2 ? "0" : "1").repeat(Number(width))).join("");

export function labelModules(value: string, format: LabelFormat) {
  if (format === "EAN13") {
    if (!/^\d{13}$/.test(value)) throw Error("EAN-13 должен содержать 13 цифр.");
    const digits = [...value].map(Number);
    const weighted = digits.reduce((sum, digit, index) => sum + digit * (index % 2 ? 3 : 1), 0);
    if (weighted % 10) throw Error("Контрольная цифра EAN-13 не совпадает.");
    const left = digits.slice(1, 7).map((digit, index) =>
      parityEAN[digits[0]][index] === "L" ? leftEAN[digit] : reverse(invert(leftEAN[digit]))).join("");
    const right = digits.slice(7).map(digit => invert(leftEAN[digit])).join("");
    return "0".repeat(11) + "101" + left + "01010" + right + "101" + "0".repeat(11);
  }
  if (format === "CODE39") {
    if (!/^[0-9A-Z .\-+$%/]{1,32}$/.test(value)) throw Error("CODE 39 принимает цифры, заглавные латинские буквы и знаки - . $ / + %.");
    return "0".repeat(10) + [...("*" + value + "*")].map((char) => {
      const mask = code39Patterns[code39Chars.indexOf(char)];
      return modules(Array.from({ length: 9 }, (_, index) => (mask & (1 << (8 - index))) ? "3" : "1").join(""));
    }).join("0") + "0".repeat(10);
  }
  if (!/^[\x20-\x7e]{1,48}$/.test(value)) throw Error("CODE 128 принимает до 48 печатных символов ASCII.");
  const digits = (offset: number) => value.slice(offset).match(/^\d+/)?.[0].length ?? 0;
  const firstRun = digits(0);
  let packed = firstRun >= 4 && firstRun % 2 === 0;
  const start = packed ? 105 : 104;
  const data: number[] = [];
  for (let offset = 0; offset < value.length;) {
    const run = digits(offset);
    if (packed && run < 2) { data.push(100); packed = false; }
    else if (!packed && run >= 4 && run % 2 === 0 && (run === value.length - offset || run >= 6)) {
      data.push(99); packed = true;
    }
    if (packed) { data.push(Number(value.slice(offset, offset + 2))); offset += 2; }
    else { data.push(value.charCodeAt(offset) - 32); offset++; }
  }
  const checksum = data.reduce((sum, digit, index) => sum + digit * (index + 1), start) % 103;
  return "0".repeat(10) + [start, ...data, checksum, 106].map(index => modules(code128[index])).join("") + "0".repeat(10);
}
