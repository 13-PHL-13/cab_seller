import { X } from "lucide-react";

export default function WindowClose({ onClose, disabled, label = "Закрыть окно" }: {
  onClose: () => void; disabled?: boolean; label?: string;
}) {
  return <button className="window-close" type="button" aria-label={label} onClick={onClose} disabled={disabled}>
    <X aria-hidden="true" size={20}/>
  </button>;
}
