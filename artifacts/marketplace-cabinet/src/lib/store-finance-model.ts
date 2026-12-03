/** Show independent amounts until every part of the profit calculation is known. */
export function storeFinanceBars(values: Array<number | null>) {
  const known = values.map(value => value !== null && Number.isFinite(value) ? value : null);
  // Expenses can already contain advertising charges. Do not infer a profit bridge
  // from these totals without an explicit, reconciled breakdown.
  return known.map(value => ({ value, from: 0, to: value ?? 0 }));
}

export function accumulateExpenseBars(values: Array<number | null>) {
  let cents = 0;
  const bars = storeFinanceBars(values).map(bar => {
    const from = cents / 100;
    if (bar.value !== null) cents += Math.round(bar.value * 100);
    return { ...bar, from, to: cents / 100 };
  });
  return { bars, total: bars.some(bar => bar.value !== null) ? cents / 100 : null };
}
