export const abcPeriodKey = "navigator-abc-period";
export const abcPeriods = [
  { days:91, title:"13 недель" }, { days:30, title:"30 дней" },
  { days:14, title:"14 дней" }, { days:7, title:"7 дней" },
];

export function abcPeriodDays() {
  const saved = Number(globalThis.localStorage?.getItem(abcPeriodKey));
  return abcPeriods.some(period => period.days === saved) ? saved : 91;
}

export const orderRatingKey = (storeId: string | number, sellerSku: string) =>
  storeId + ":" + sellerSku.trim().normalize("NFC").toLocaleLowerCase("ru");
