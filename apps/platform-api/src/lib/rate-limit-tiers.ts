import type { FastifyRequest } from 'fastify';

// Per-route tiers (FO ADR-0015:11-13). Registered as helper factories that route
// modules attach through `config.rateLimit`. The sensitive tier is consumed by
// the four `POST /permissions/requests/:id/{approve,reject,need-more-info,deny}`
// decision routes (modules/permissions/routes.ts).
//
// The key generator is injected by the caller: it closes over
// sessionService and the rate-limit actor cache, which stay in
// composition/core-transport.ts (lib/ must not import modules/auth).
export type AddressStatePutTier = {
  max: number;
  timeWindow: string;
  routeGroup: string;
};

const ATTACHMENT_MUTATION_MAX = 20;
const RECEIVED_LOG_UPLOAD_MAX = 120;
// One day in 30-minute chunks is 49 reads; downstream sources are protected by per-target concurrency.
export const SESSION_MENU_QUERY_MAX = 600;

export function buildRateLimitTiers(
  keyGenerator: (req: FastifyRequest) => Promise<string>,
  receivedLogKeyGenerator = keyGenerator,
): {
  similarityPreview: Record<string, unknown>;
  mutation: Record<string, unknown>;
  sensitive: Record<string, unknown>;
  read: Record<string, unknown>;
  notificationState: Record<string, unknown>;
  triage: Record<string, unknown>;
  reporterEdit: Record<string, unknown>;
  attachmentMutation: Record<string, unknown>;
  receivedLogUpload: Record<string, unknown>;
  addressStatePut: AddressStatePutTier;
} {
  return {
    addressStatePut: { max: 600, timeWindow: '1 hour', routeGroup: 'address_state_put' },
    similarityPreview: { max: 10, timeWindow: '1 minute', keyGenerator, routeGroup: 'similarity_preview' },
    mutation: {
      max: 10,
      timeWindow: '1 minute',
      keyGenerator,
      routeGroup: 'mutation',
    },
    sensitive: {
      max: 5,
      timeWindow: '1 minute',
      keyGenerator,
      routeGroup: 'sensitive',
    },
    // Notification read/archive state is frequent, so it uses a separate 60/min Actor bucket.
    notificationState: {
      max: 60,
      timeWindow: '1 minute',
      keyGenerator,
      routeGroup: 'notification_state',
    },
    // VOC triage commits are a frequent operator loop, separate from the shared mutation bucket.
    triage: {
      max: 60,
      timeWindow: '1 minute',
      keyGenerator,
      routeGroup: 'triage',
    },
    // TODO(F18 follow-up): add admin bypass for the read tier once the
    // admin-role detection helper lands (see plan §C3 follow-up F18).
    read: {
      max: 300,
      timeWindow: '1 minute',
      keyGenerator,
      routeGroup: 'read',
    },
    // Slice 3 #17 — Reporter pre-triage edit (PATCH /vocs/:id/description).
    // 30/min per actor (more permissive than generic `mutation: 10/min` because
    // a single edit session can produce several saves; less than read tier).
    // Plan §spec issue #17.
    reporterEdit: {
      max: 30,
      timeWindow: '1 minute',
      keyGenerator,
      routeGroup: 'reporter_edit',
    },
    // PLAN-22 C3a — POST /attachments. 20/min per actor. Admin bypass is a
    // documented follow-up: it depends on the same admin-role helper called
    // out for the read tier above; once that lands, both tiers gain `skip`.
    attachmentMutation: {
      max: ATTACHMENT_MUTATION_MAX,
      timeWindow: '1 minute',
      keyGenerator,
      routeGroup: 'attachment_mutation',
    },
    // Admit all 24 hourly files in one selection. A 1,000-file Round spans about nine minutes.
    // Bound admitted bytes to 120 × 32 MiB per minute per workspace and actor.
    // Requests without a resolved session actor keep the attachment mutation ceiling per IP.
    // The client sends two at a time. Shared server admission and the 32 MiB archive cap bound concurrent work.
    receivedLogUpload: {
      max: (req: FastifyRequest, key: string) => key === req.ip ? ATTACHMENT_MUTATION_MAX : RECEIVED_LOG_UPLOAD_MAX,
      timeWindow: '1 minute',
      keyGenerator: receivedLogKeyGenerator,
      routeGroup: 'received_log_upload',
    },
  };
}
