const cents = (amount: number) => Math.round(amount * 100);
const money = (amount: number) => cents(amount) / 100;

export function promotionThreshold(units: number, price: number, actionPrice: number, cost: number, regularCharges: number, actionCharges: number) {
  if (!Number.isSafeInteger(units) || units <= 0 || ![price, actionPrice, cost, regularCharges, actionCharges].every(Number.isFinite) ||
      price <= 0 || actionPrice <= 0 || cost < 0 || regularCharges < 0 || actionCharges < 0) return null;
  const regular = cents(price) - cents(cost) - cents(regularCharges);
  const action = cents(actionPrice) - cents(cost) - cents(actionCharges);
  const target = units * regular;
  if (![regular, action, target].every(Number.isSafeInteger)) return null;
  const required = regular > 0 && action > 0 ? Math.ceil(target / action) : null;
  return { regular: regular / 100, action: action / 100, target: target / 100, required,
    change: required === null ? null : (required / units - 1) * 100 };
}

export function currencyPurchase(amount: number, quantity: number, rublesPerUnit: number, rubleCharges: number, payoutRate?: number) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || ![amount, rublesPerUnit, rubleCharges].every(Number.isFinite) ||
      amount <= 0 || rublesPerUnit <= 0 || rubleCharges < 0) return null;
  const batch = amount * rublesPerUnit + rubleCharges;
  if (!Number.isSafeInteger(cents(batch))) return null;
  const unit = money(batch / quantity);
  const minimum = payoutRate !== undefined && payoutRate > 0 && payoutRate <= 1
    ? Math.ceil(batch / quantity / payoutRate * 100 - 1e-8) / 100 : null;
  return { batch: money(batch), unit, minimum: Number.isFinite(minimum) ? minimum : null };
}
