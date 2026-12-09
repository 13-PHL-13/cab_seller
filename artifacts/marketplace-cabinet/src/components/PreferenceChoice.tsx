import { useId } from "react";

export default function PreferenceChoice({ label, value, choices, onChange, disabled }: {
  label: string;
  value: number;
  choices: { value: number; label: string }[];
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return <fieldset className="preference-choice" disabled={disabled}>
    <legend>{label}</legend>
    <div className="shop-switch">
      {choices.map(choice => <label key={choice.value}>
        <input type="radio" name={name} value={choice.value} checked={value === choice.value}
          onChange={() => onChange(choice.value)} />
        <span>{choice.label}</span>
      </label>)}
    </div>
  </fieldset>;
}
