import { Label, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@ap/ui';
import type { permissionScopeKindSchema } from '@ap/feature-shared';
import { useId } from 'react';

export type GrantScopeKind = typeof permissionScopeKindSchema.options[number];

type Choice<T extends string> = { value: T; label: string };

export function PermissionGrantScopeSelect<T extends string>({
  label, value, choices, onChange, disabled, placeholder, error,
}: {
  label: string;
  value: T | '';
  choices: readonly Choice<T>[];
  onChange: (value: T) => void;
  disabled: boolean;
  placeholder?: string;
  error?: string | undefined;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={next => {
        const choice = choices.find(item => item.value === next);
        if (choice) onChange(choice.value);
      }} disabled={disabled}>
        <SelectTrigger id={id} aria-label={label} aria-invalid={error !== undefined}
          aria-describedby={error ? `${id}-error` : undefined}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {choices.map(choice => <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
      {error ? <p id={`${id}-error`} role="alert" className="text-xs text-text-danger-label">{error}</p> : null}
    </div>
  );
}
