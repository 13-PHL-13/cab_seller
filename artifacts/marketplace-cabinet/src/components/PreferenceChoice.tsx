import { useId } from "react";

export default function PreferenceChoice<Value extends number | string>({ label, value, choices, onChange, disabled }: {
  label: string;
  value: Value;
  choices: { value: Value; label: string }[];
  onChange: (value: Value) => void;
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
