import { useState } from "react";

type ValueLabel = { x: number; y: number; text: string; priority: number };

const whole = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const compact = new Intl.NumberFormat("ru-RU", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function chartNumber(value: number, shorten = false) {
  return (shorten ? compact : whole).format(value);
}

export function placeValueLabels<T extends ValueLabel>(labels: T[], left: number, right: number) {
  const placed: Array<{ label: T; left: number; right: number }> = [];
  for (const label of [...labels].sort((a, b) => b.priority - a.priority)) {
    const halfWidth = label.text.length * 3.7 + 2;
    const start = label.x - halfWidth;
    const end = label.x + halfWidth;
    if (start < left || end > right || placed.some(other =>
      Math.abs(label.y - other.label.y) < 14 && start < other.right && end > other.left
    )) continue;
    placed.push({ label, left: start, right: end });
  }
  return placed.map(({ label }) => label);
}

export function useChartValueLabels<T>(
  rows: T[],
  readValue: (row: T) => number,
  formatValue: (value: number, compact: boolean) => string,
  axisSpace: number,
  pointPadding = 0,
) {
  const [width, setWidth] = useState(0);
  const chartWidth = Math.max(0, width - axisSpace);
  const step = chartWidth / Math.max(1, rows.length);
  const pointSpan = Math.max(0, chartWidth - pointPadding * 2);
  const candidates = rows.flatMap((row, index) => {
    const value = readValue(row);
    const x = pointPadding && rows.length > 1
      ? pointPadding + index * pointSpan / (rows.length - 1)
      : (index + 0.5) * step;
    return Number.isFinite(value) ? [{
      index, value, x, y: 0,
      text: formatValue(value, width < 550), priority: 0,
    }] : [];
  });
  const peak = Math.max(...candidates.map(candidate => candidate.value));
  const last = candidates.at(-1)?.index;
  const selected = placeValueLabels(candidates.map(candidate => ({
    ...candidate, priority: candidate.index === last ? 2 : candidate.value === peak ? 1 : 0,
  })), -8, chartWidth + 8);
  const labels = new Map(selected.map(candidate => [candidate.index, candidate.text]));
  return {
    data: rows.map((row, index) => ({ ...row, chartLabel: labels.get(index) })),
    onResize: setWidth,
  };
}
