import type { Meta, StoryObj } from '@storybook/react-vite';
import { formStates, type FormStateId } from 'virtual:state-designs';
import { FormStateSamples, getFormSample } from './FormStateSamples';
import { StateCard, StateCollectionShell } from './StateCollection';

const formMeanings = {
  selection: 'Selected values stay visible in the closed control.',
  focus: 'Keyboard focus is visible on the control or its enclosing field.',
  valuePreservation: 'Long values remain available when the visible field is narrow.',
};

function FormStateCollection() {
  const ids = Object.keys(formStates) as FormStateId[];
  return <StateCollectionShell title="Form" sourcePath="forms/__fixtures__/formStates.design.ts"
    meanings={formMeanings} totalCount={ids.length} renderedCount={ids.filter(getFormSample).length}>
    {ids.map(id => {
      const { label, expected } = formStates[id];
      const Sample = getFormSample(id);
      return <div key={id} className="min-w-0 xl:col-span-2">
        <StateCard stateId={id} label={label} expected={expected} tokens={[]}
          sample={Sample ? () => <FormStateSamples Sample={Sample} /> : undefined} />
      </div>;
    })}
  </StateCollectionShell>;
}

const meta = {
  id: 'form-states',
  title: '상태 모음/Form',
  component: FormStateCollection,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof FormStateCollection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllStates: Story = {};
