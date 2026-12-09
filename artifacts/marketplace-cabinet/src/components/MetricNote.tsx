import { useId, type ReactNode } from "react";

export default function MetricNote({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return <span className="metric-note">
    <button type="button" className="metric-note-trigger" popoverTarget={id} aria-label={label}><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true"><circle cx="8" cy="8" r="6.3"/><path d="M8 7.2v4" strokeLinecap="round"/><circle cx="8" cy="5" r=".65" fill="currentColor" stroke="none"/></svg></button>
    <span className="metric-note-panel" id={id} popover="auto" role="note">{children}</span>
  </span>;
}
