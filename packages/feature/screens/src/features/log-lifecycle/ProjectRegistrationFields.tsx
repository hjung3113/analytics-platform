import { useState, type ComponentType } from 'react';
import { Button, DatePicker, FormField, Input } from '@ap/ui';
import { useHostText } from '../../lib/host/host-text';
import type { ProjectOwnerInput, ProjectRegistrationInput, ProjectSoftwarePickerProps } from './contracts';
import { formText, sharedText } from './messages';
import { Choice } from './presentation';

type Props = {
  modelId: string;
  value: ProjectRegistrationInput;
  onChange<K extends keyof ProjectRegistrationInput>(key: K, value: ProjectRegistrationInput[K]): void;
  projectOwner: ProjectOwnerInput | undefined;
  ProjectSoftwarePicker: ComponentType<ProjectSoftwarePickerProps>;
  errors: Record<string, string | undefined>;
  locked: boolean;
  dateValid: boolean;
  setDateValid(valid: boolean): void;
};

const TARGET_DATE_OFFSETS = [1, 7, 30] as const;

function targetDateAfter(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function ProjectRegistrationFields({
  modelId, value: { kind, owner, software, targetDate }, onChange, projectOwner, ProjectSoftwarePicker,
  errors, locked, dateValid, setDateValid,
}: Props) {
  const { lang, tx } = useHostText();
  const [dateRevision, setDateRevision] = useState(0);
  const ownerField = {
    id: 'lifecycle-ownerActorId', label: tx(formText.owner), value: owner, required: true, disabled: locked,
    error: errors.ownerActorId,
    onChange: (person: typeof owner) => { onChange('owner', person); },
  };
  const createOwnerField = projectOwner ? <projectOwner.Picker {...ownerField} search={projectOwner.search} clearPlacement="inside"
    initialOptions={projectOwner.initialOptions} initialOptionsLabel={projectOwner.initialOptionsLabel} /> : <FormField id={ownerField.id} label={ownerField.label}
    required requiredMark="text" requiredText={tx(sharedText.requiredMark)} error={ownerField.error} hint={tx(formText.ownerSearchUnavailable)}>
    {control => <Input {...control} inputSize="toolbar" disabled />}
  </FormField>;
  const createSoftwareField = <ProjectSoftwarePicker
    modelId={modelId} id="lifecycle-softwareId" label={tx(formText.softwareVersion)} placeholder={tx(formText.softwareVersionPlaceholder)} value={software}
    clearPlacement="inside" disabled={locked} error={errors.softwareId} onChange={next => { onChange('software', next); }} />;
  const createTargetDateField = <FormField id="lifecycle-targetDate" label={tx(formText.targetDate)} error={errors.targetDate}>
    {control => <div className="grid gap-1.5">
      <div className="flex flex-wrap gap-1.5">
        {TARGET_DATE_OFFSETS.map(days => <Button key={days} type="button" size="sm" variant="secondary"
          disabled={locked} onClick={() => {
            const value = targetDateAfter(days);
            // Reapply an unchanged date when invalid typing left a different draft in DatePicker.
            if (!dateValid && targetDate === value) setDateRevision(revision => revision + 1);
            onChange('targetDate', value);
          }}>{tx(formText.targetDateOffset(days))}</Button>)}
      </div>
      <DatePicker {...control} key={dateRevision} value={targetDate} locale={lang}
        messages={{
          open: tx(formText.openCalendar), clear: tx(formText.clearDate),
          previous: tx(formText.previousMonth), next: tx(formText.nextMonth), invalid: tx(formText.targetDateInvalid),
        }}
        disabled={locked} showValidation={Boolean(errors.targetDate)} onValidityChange={setDateValid}
        onChange={value => onChange('targetDate', value ?? '')} />
    </div>}
  </FormField>;
  return <>
    <Choice label={tx(formText.projectKind)} value={kind} onChange={value => onChange('kind', value)} onReselect={value => onChange('kind', value)}
      options={[[ 'new', tx(formText.kindNew) ], ['redevelopment', tx(formText.kindRedevelopment)]]} disabled={locked} />
    {createOwnerField}
    {createSoftwareField}
    {createTargetDateField}
  </>;
}
