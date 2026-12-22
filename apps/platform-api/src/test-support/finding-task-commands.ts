import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { SESSION_COOKIE_NAME } from './auth.js';

/** Session cookies per step; separate actors keep a long scenario under each actor's mutation limit. */
export interface FindingTaskActors {
  requester: string;
  reviewer: string;
  converter: string;
}

/** The Finding → Task commands over HTTP. A step that is not the one under test throws when it is refused. */
export function findingTaskCommands(app: FastifyInstance, actors: FindingTaskActors) {
  const post = (cookie: string, url: string, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}`, 'idempotency-key': randomUUID() },
      payload,
    });
  async function created(response: ReturnType<typeof post>, status: number): Promise<string> {
    const answer = await response;
    if (answer.statusCode !== status) {
      throw new Error(`expected ${status}, got ${answer.statusCode}: ${answer.body}`);
    }
    return answer.json<{ id: string }>().id;
  }
  async function approvedRequest(findingId: string): Promise<string> {
    const request = await created(
      post(actors.requester, `/findings/${findingId}/request-task`, {
        evidence_summary: 'Synthetic evidence',
        requested_outcome: 'Synthetic outcome',
      }),
      201,
    );
    await created(post(actors.reviewer, `/task-requests/${request}/approve`, {}), 200);
    return request;
  }
  const convert = (requestId: string) =>
    created(
      post(actors.converter, `/task-requests/${requestId}/convert`, { title: 'Synthetic Task' }),
      201,
    );
  return {
    approvedRequest,
    convert,
    /** Request, approve and convert: returns the new Task's id. */
    convertNew: async (findingId: string) => convert(await approvedRequest(findingId)),
  };
}
