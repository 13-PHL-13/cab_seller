import { useId, type ReactNode } from "react";

export default function MetricNote({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return <span className="metric-note">
    <button type="button" className="metric-note-trigger" popoverTarget={id} aria-label={label}>!</button>
    <span className="metric-note-panel" id={id} popover="auto" role="note">{children}</span>
  </span>;
}
