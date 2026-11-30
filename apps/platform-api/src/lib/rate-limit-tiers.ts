import type { FastifyRequest } from 'fastify';

// Per-route tiers (FO ADR-0015:11-13). Registered as helper factories that route
// modules attach through `config.rateLimit`. The sensitive tier is consumed by
// the four `POST /permissions/requests/:id/{approve,reject,need-more-info,deny}`
// decision routes (modules/permissions/routes.ts).
//
// The key generator is injected by the caller: it closes over
// sessionService and the rate-limit actor cache, which stay in server.ts
// (lib/ must not import modules/auth).
export type AddressStatePutTier = {
  max: number;
  timeWindow: string;
  keyGenerator: (req: FastifyRequest) => Promise<string>;
  routeGroup: string;
};

export function buildRateLimitTiers(
  keyGenerator: (req: FastifyRequest) => Promise<string>,
): {
  similarityPreview: Record<string, unknown>;
  mutation: Record<string, unknown>;
  sensitive: Record<string, unknown>;
  read: Record<string, unknown>;
  notificationState: Record<string, unknown>;
  triage: Record<string, unknown>;
  reporterEdit: Record<string, unknown>;
  attachmentMutation: Record<string, unknown>;
  addressStatePut: AddressStatePutTier;
} {
  return {
    addressStatePut: { max: 600, timeWindow: '1 hour', keyGenerator, routeGroup: 'address_state_put' },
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
      max: 20,
      timeWindow: '1 minute',
      keyGenerator,
      routeGroup: 'attachment_mutation',
    },
  };
}
