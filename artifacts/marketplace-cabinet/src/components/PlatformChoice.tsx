import PreferenceChoice from "./PreferenceChoice";

export default function PlatformChoice({ value, onChange, all = "all", wb = "wildberries", label = "Площадка",
  available }: {
  value: string;
  onChange: (value: string) => void;
  all?: string;
  wb?: string;
  label?: string;
  available?: string[];
}) {
  const platforms = [{ value:"ozon", label:"Ozon" }, { value:wb, label:"ВБ" }]
    .filter(choice => !available || available.includes(choice.value) || choice.value === value);
  return <PreferenceChoice label={label} value={value} onChange={onChange}
    choices={[{ value:all, label:"Все площадки" }, ...platforms]} />;
}
