/** Mock answers for the interval-steps test menu, computed from the generated dataset. This is the server's half, not the menu's. */
import { defineMockEndpoint, type AnyMockEndpoint } from '@ap/mock-server';
import { generateSyntheticDataset } from '@ap/server-conformance/datasets';
import { intervalSteps, type RunListRow, type RunParams } from './intervalSteps';
import { groupSum, inPeriod, trustFor, wallClock } from './mockRows';

const { runs } = generateSyntheticDataset('interval-steps', 'abilities').tables;
/** The highest revision of a run is its current row; later rows of one run come after earlier ones. */
const current = [...new Map([...runs].sort((a, b) => a.revision - b.revision).map(run => [run.runId, run])).values()];
const all: RunListRow[] = current.map(run => ({
  runId: run.runId, subjectKey: run.subjectKey, startAt: wallClock(run.startAt), quantity: run.quantity,
  elapsedSeconds: run.elapsed === null ? null : run.elapsedUnit === 'ms' ? run.elapsed / 1000 : run.elapsed,
})).sort((a, b) => a.runId.localeCompare(b.runId));

function select(context: { from: string | null; to: string | null }, params: RunParams): RunListRow[] {
  return all.filter(row => inPeriod(row.startAt, context)
    && (!params.subject || row.subjectKey === params.subject)
    && (!params.runs || params.runs.includes(row.runId))
    && (!params.subjects || params.subjects.includes(row.subjectKey))
    && (!params.days || (row.startAt.slice(0, 10) >= params.days[0] && row.startAt.slice(0, 10) <= params.days[1])));
}
const isEmpty = (data: { rows: readonly unknown[] }) => data.rows.length === 0;
const responseMetadata = () => trustFor('synthetic.interval_steps');

export const intervalStepsMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(intervalSteps.options, { handle: ({ context }) => {
    const rows = select(context, {});
    const subjects = [...new Set(rows.map(row => row.subjectKey))].sort();
    const label = (value: string) => ({ ko: value, en: value });
    return { groups: subjects.map(subject => ({ id: subject, label: label(subject), lists: { runs: rows.filter(row => row.subjectKey === subject).map(row => ({ value: row.runId, label: label(row.runId) })) } })) };
  }, isEmpty: data => data.groups.length === 0, responseMetadata }),
  defineMockEndpoint(intervalSteps.bySubject, { handle: ({ context, params }) => ({ rows: groupSum(select(context, params), row => row.subjectKey, row => row.quantity).map(([subjectKey, quantity]) => ({ subjectKey, quantity })) }), isEmpty, responseMetadata }),
  // A ratio of sums: total seconds over total quantity of the runs that ended, never a mean of per-run ratios.
  defineMockEndpoint(intervalSteps.perUnit, { handle: ({ context, params }) => {
    const ended = select(context, params).filter(row => row.elapsedSeconds !== null);
    const seconds = new Map(groupSum(ended, row => row.subjectKey, row => row.elapsedSeconds ?? 0));
    return { rows: groupSum(ended, row => row.subjectKey, row => row.quantity).map(([subjectKey, units]) => ({ subjectKey, units, secondsPerUnit: units ? Math.round((seconds.get(subjectKey) ?? 0) / units * 100) / 100 : null })) };
  }, isEmpty, responseMetadata }),
  defineMockEndpoint(intervalSteps.byRun, { handle: ({ context, params }) => ({ rows: select(context, params) }), isEmpty, responseMetadata }),
  defineMockEndpoint(intervalSteps.byDay, { handle: ({ context, params }) => ({ rows: groupSum(select(context, params), row => row.startAt.slice(0, 10), row => row.quantity).map(([day, quantity]) => ({ day, quantity })) }), isEmpty, responseMetadata }),
  defineMockEndpoint(intervalSteps.parts, { handle: ({ context, params }) => {
    const rows = select(context, params);
    const names = (key: (row: RunListRow) => string) => [...new Set(rows.map(key))].sort();
    const part = (subjectKey: string, of: RunListRow[]) => {
      const ended = of.filter(row => row.elapsedSeconds !== null);
      const [quantity, units, seconds] = [of, ended].map(list => list.reduce((total, row) => total + row.quantity, 0)).concat(ended.reduce((total, row) => total + (row.elapsedSeconds ?? 0), 0));
      return { subjectKey, quantity: quantity ?? 0, secondsPerUnit: units ? (seconds ?? 0) / units : null };
    };
    return { rows: names(row => row.subjectKey).flatMap(subject => {
      const own = rows.filter(row => row.subjectKey === subject);
      return params.perDay ? names(row => row.startAt.slice(0, 10)).map(day => ({ ...part(subject, own.filter(row => row.startAt.startsWith(day))), day: `${day}T00:00:00` })) : [part(subject, own)];
    }) };
  }, isEmpty, responseMetadata }),
  defineMockEndpoint(intervalSteps.exportRows, { handle: ({ context, params }) => select(context, params), isEmpty: data => data.length === 0, responseMetadata }),
  defineMockEndpoint(intervalSteps.runs, { handle: ({ context, params }) => { const rows = select(context, params); return { rows, total: rows.length }; }, isEmpty, responseMetadata }),
];
