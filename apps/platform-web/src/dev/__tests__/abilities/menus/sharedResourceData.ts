/** Mock answers for the shared-resource test menu, computed from the generated dataset. This is the server's half, not the menu's. */
import { defineMockEndpoint, type AnyMockEndpoint } from '@ap/mock-server';
import { generateSyntheticDataset } from '@ap/server-conformance/datasets';
import { sharedResource, type EventListRow, type EventParams } from './sharedResource';
import { groupSum, inPeriod, trustFor, wallClock } from './mockRows';

const { events, links } = generateSyntheticDataset('shared-resource', 'abilities').tables;
const objectsOf = (eventId: string) => links.filter(link => link.eventId === eventId).map(link => link.objectKey);
const all: EventListRow[] = events.map(event => ({ eventId: event.eventId, resourceKey: event.resourceKey, startAt: wallClock(event.startAt), objects: objectsOf(event.eventId).length }));

function select(context: { from: string | null; to: string | null }, params: EventParams): EventListRow[] {
  return all.filter(row => inPeriod(row.startAt, context)
    && (!params.resource || row.resourceKey === params.resource)
    && (!params.objects || objectsOf(row.eventId).some(object => params.objects?.includes(object)))
    && (!params.resources || params.resources.includes(row.resourceKey))
    && (!params.days || (row.startAt.slice(0, 10) >= params.days[0] && row.startAt.slice(0, 10) <= params.days[1])));
}
const isEmpty = (data: { rows: readonly unknown[] }) => data.rows.length === 0;
const responseMetadata = () => trustFor('synthetic.shared_resource');
const counts = (rows: EventListRow[], key: (row: EventListRow) => string) => ({ rows: groupSum(rows, key, () => 1).map(([value, count]) => ({ key: value, events: count })) });

export const sharedResourceMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(sharedResource.objects, { handle: () => ({ options: [...new Set(links.map(link => link.objectKey))].sort().map(value => ({ value, label: { ko: value, en: value } })) }), isEmpty: data => data.options.length === 0, responseMetadata }),
  defineMockEndpoint(sharedResource.byResource, { handle: ({ context, params }) => counts(select(context, params), row => row.resourceKey), isEmpty, responseMetadata }),
  defineMockEndpoint(sharedResource.byDay, { handle: ({ context, params }) => counts(select(context, params), row => row.startAt.slice(0, 10)), isEmpty, responseMetadata }),
  defineMockEndpoint(sharedResource.parts, { handle: ({ context, params }) => {
    const rows = select(context, params);
    const days = [...new Set(rows.map(row => row.startAt.slice(0, 10)))].sort();
    return { rows: counts(rows, row => row.resourceKey).rows.flatMap(({ key, events }) => params.perDay
      ? days.map(day => ({ key, day: `${day}T00:00:00`, events: rows.filter(row => row.resourceKey === key && row.startAt.startsWith(day)).length })) : [{ key, events }]) };
  }, isEmpty, responseMetadata }),
  defineMockEndpoint(sharedResource.exportRows, { handle: ({ context, params }) => select(context, params), isEmpty: data => data.length === 0, responseMetadata }),
  defineMockEndpoint(sharedResource.events, { handle: ({ context, params }) => { const rows = select(context, params); return { rows, total: rows.length }; }, isEmpty, responseMetadata }),
];
