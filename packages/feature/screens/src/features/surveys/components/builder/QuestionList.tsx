import { SURVEY_BUILDER_COPY } from '../../../../lib/copy/survey-builder';
import { Button, useListMotion } from '@ap/ui';
import { ChevronDown, ChevronUp, GripVertical, Plus, Trash2 } from 'lucide-react';
import * as React from 'react';
import type { SurveyQuestion } from '../../types';

export function QuestionList({
  addButtonRef,
  removalControl,
  questions,
  editable,
  locked = false,
  selectedId,
  onSelect,
  onRemove,
  onAdd,
  onReorder,
}: {
  addButtonRef: React.RefObject<HTMLButtonElement | null>;
  removalControl: (id: string) => React.RefCallback<HTMLElement>;
  questions: SurveyQuestion[];
  editable: boolean;
  locked?: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
  onReorder: (fromId: string, toId: string) => void;
}) {
  const listMotion = useListMotion();
  const [drag, setDrag] = React.useState<{ fromId: string; overId?: string } | null>(null);
  const canMutate = editable && !locked;
  if (drag && (!canMutate || !questions.some(({ id }) => id === drag.fromId))) {
    setDrag(null);
  }
  return (
    <section className="min-h-0 overflow-y-auto border-r border-border-subtle p-3">
      <div className="mb-3 flex items-center justify-between">
        <span className="text-sm font-medium">질문 {questions.length}</span>
        {editable && (
          <Button ref={addButtonRef} size="sm" disabled={locked} onClick={onAdd}>
            <Plus className="h-4 w-4" />새 질문 추가
          </Button>
        )}
      </div>
      <div ref={listMotion} className="space-y-1">
        {questions.map((question, index) => (
          <div
            key={question.id}
            draggable={canMutate}
            data-testid={`survey-question-row-${question.id}`}
            data-drag-over={drag?.overId === question.id ? 'true' : undefined}
            onDragStart={(event) => {
              if (!canMutate || event.target !== event.currentTarget) return;
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', question.id);
              setDrag({ fromId: question.id });
            }}
            onDragOver={(event) => {
              if (!canMutate || drag === null) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDrag({ fromId: drag.fromId, overId: question.id });
            }}
            onDragLeave={(event) => {
              if (
                drag?.overId === question.id &&
                !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
              ) {
                setDrag({ fromId: drag.fromId });
              }
            }}
            onDrop={(event) => {
              if (drag === null) return;
              event.preventDefault();
              if (canMutate) onReorder(drag.fromId, question.id);
              setDrag(null);
            }}
            onDragEnd={() => {
              setDrag(null);
            }}
            className={`relative w-full rounded text-left text-sm hover:bg-surface-card ${selectedId === question.id ? 'bg-surface-card' : ''} ${drag?.overId === question.id ? 'ring-2 ring-focus-ring' : ''}`}
          >
            <button
              type="button"
              onClick={() => onSelect(question.id)}
              className="flex w-full items-center gap-2 px-2 py-2 pr-28 text-left"
            >
              {editable && <GripVertical className="h-3.5 w-3.5" aria-label="질문 드래그 핸들" />}
              <span>Q{index + 1}</span>
              <span
                className={`min-w-0 flex-1 truncate ${question.prompt.trim().length === 0 ? 'text-text-muted' : ''}`}
              >
                {question.prompt.trim().length === 0
                  ? SURVEY_BUILDER_COPY.questionTitleMissing
                  : question.prompt}
              </span>
            </button>
            {editable && (
              <span className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const target = questions[index - 1];
                    if (target) onReorder(question.id, target.id);
                  }}
                  aria-label={`Q${index + 1} 위로 이동`}
                  disabled={locked || index === 0}
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = questions[index + 1];
                    if (target) onReorder(question.id, target.id);
                  }}
                  aria-label={`Q${index + 1} 아래로 이동`}
                  disabled={locked || index === questions.length - 1}
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                <button
                  ref={removalControl(question.id)}
                  type="button"
                  onClick={() => onRemove(question.id)}
                  aria-label={SURVEY_BUILDER_COPY.deleteQuestionLabel(index + 1)}
                  disabled={locked}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </span>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
