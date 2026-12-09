import { useId } from 'react';
import { Label, RadioGroup, RadioGroupItem } from '@ap/ui';

/** `hint`: a short note under the choice, for what happens after Save that the label cannot say (for example a second step). */
export type VisibilityOption = { value: string; label: string; hint?: string };
export type VisibilityOptionsPickerProps = {
  label: string;
  value: string;
  onChange(next: string): void;
  options: readonly VisibilityOption[];
  disabled?: boolean;
};

/** Shared audience choices used by saved views and inline custom-group saves. */
export function VisibilityOptionsPicker({ label, value, onChange, options, disabled = false }: VisibilityOptionsPickerProps) {
  const id = useId();
  return <fieldset className="space-y-1">
    <legend className="text-xs text-text-secondary">{label}</legend>
    <RadioGroup disabled={disabled} value={value} onValueChange={onChange}>
      {/* IDs come from the position, never the value: a value may hold spaces or end in `-hint` (another option's hint ID). */}
      {options.map((option, index) => <div key={option.value} className="space-y-0.5">
        <div className="flex items-center gap-2">
          <RadioGroupItem id={`${id}-option-${index}`} value={option.value} aria-describedby={option.hint ? `${id}-hint-${index}` : undefined} />
          <Label htmlFor={`${id}-option-${index}`}>{option.label}</Label>
        </div>
        {option.hint && <p id={`${id}-hint-${index}`} className="break-keep pl-6 text-caption text-text-muted">{option.hint}</p>}
      </div>)}
    </RadioGroup>
  </fieldset>;
}
