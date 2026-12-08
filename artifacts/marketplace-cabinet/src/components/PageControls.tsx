import { useEffect, useRef, useState } from "react";
import { ArrowUp, ChevronDown } from "lucide-react";

export default function PageControls({ hasDashboardToggle }: { hasDashboardToggle: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLDetailsElement[]>([]);
  const [position, setPosition] = useState({ topVisible: false, right: 16 });
  const [folds, setFolds] = useState({ any: false, open: false });

  const sections = () => [...(root.current?.closest("main")?.querySelectorAll<HTMLDetailsElement>("details") ?? [])]
    .filter(item => !item.parentElement?.closest("details, dialog, form"));

  useEffect(() => {
    const main = root.current?.closest("main");
    if (!main) return;
    const measure = () => {
      const right = Math.max(12, Math.ceil(window.innerWidth - main.getBoundingClientRect().right + 12));
      const topVisible = Math.max(main.scrollTop, window.scrollY) > 280;
      setPosition(before => before.right === right && before.topVisible === topVisible ? before : { right, topVisible });
    };
    const check = () => {
      const items = sections();
      setFolds(before => {
        const any = items.length > 0, open = items.some(item => item.open);
        return before.any === any && before.open === open ? before : { any, open };
      });
    };
    const resize = new ResizeObserver(measure);
    const details = new MutationObserver(check);
    resize.observe(main);
    if (!hasDashboardToggle) details.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    main.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    measure();
    if (!hasDashboardToggle) check();
    return () => {
      resize.disconnect();
      details.disconnect();
      main.removeEventListener("scroll", measure);
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [hasDashboardToggle]);

  function toggle() {
    const items = sections();
    const open = items.filter(item => item.open);
    if (open.length) {
      const nearest = open.find(item => item.getBoundingClientRect().bottom > 110);
      previous.current = open;
      for (const item of open) item.open = false;
      if (nearest && nearest.getBoundingClientRect().bottom < 110) nearest.scrollIntoView({ block: "start" });
    } else {
      const restore = previous.current.filter(item => items.includes(item));
      for (const item of restore.length ? restore : items) item.open = true;
    }
  }
  function toTop() {
    const main = root.current?.closest("main");
    const target = main && main.scrollTop > 0 ? main : window;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    target.scrollTo({ top: 0, behavior });
  }

  return <div ref={root} className="page-controls">
    {!hasDashboardToggle && <button type="button" className="btn btn-primary page-fold-control" disabled={!folds.any}
      aria-expanded={folds.open} onClick={toggle}>{folds.any && !folds.open ? "Развернуть всё" : "Свернуть всё"}<ChevronDown aria-hidden="true" size={16} /></button>}
    {position.topVisible && <button type="button" className="page-back-top" style={{ right: position.right }}
      aria-label="Вернуться в начало страницы" onClick={toTop}><ArrowUp aria-hidden="true" size={21} /></button>}
  </div>;
}
