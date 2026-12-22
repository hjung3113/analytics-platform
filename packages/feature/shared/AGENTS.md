# Shared Package Agent Guide

## Allowed Content

- Generated API types; validation schemas; enum constants and discriminated unions; DTO helpers that do not orchestrate workflows.
- Pure utilities with no app, database, or UI dependency.
- Managed System, Analytics Area, Role Level, status, source context, severity, permission, attachment, rich-content, and relation-type vocabulary when shared by backend and frontend contracts.

## Core definitions

- `src/core/` holds every definition the core server uses; its entry is `@ap/feature-shared/core`. The barrel re-exports it and `./enums` re-exports its enum bindings only, so product code and the web app need no second import.
- A file under `src/core/` imports no feature-shared file outside that folder, by value or by type (boundary rule 17). The package's other allowed dependencies (`zod`, types of `@ap/contracts`) stay allowed. A `server-platform` or `server-mixed` module, `apps/platform-api/src/lib/` and a schema file the core server owns import `/core`, never the barrel or `./enums` (rule 14).
- Core is platform vocabulary, even when a closed list names a product: capabilities, entity-link types and pairs, notification types, attachment parent kinds and intake profiles, actor and role values, permission and registry wire shapes, error codes, usage names, coverage thresholds.
- Not core: the wire shapes, statuses, rules and audit detail schemas of a VOC, VOC cluster, Finding, Survey, Task Request, Task, Milestone, Log or EQV record. Split a mixed file by definition: the core part moves, the old file re-exports it.
- The rich-content rules of a product surface (`src/rich-content/allowlist.ts`) stay with the products. The server's sanitizer takes the allowlist its caller passes; the generic `comment` rule is the SDK's.
- Audit detail schemas stay here, one file per owner: `src/core/audit/` for the platform, `src/audit/` for the products. No file joins them; the owning server module declares its event table (`apps/platform-api/src/modules/<module>/audit-events.ts`).

## Forbidden Content

- Imports from `apps/platform-api`, `packages/feature/screens`, or `src/ui`.
- SDK imports in source, except types of exactly `@ap/contracts` through `import type`, `export type … from` or `import('…').T` (boundary rule 11): take a contract type from there instead of copying it. A value stays a copy pinned by a test.
- Database access; HTTP clients; React components or hooks.
- Permission decisions with runtime authority; domain workflow orchestration; Managed System default owner/reviewer resolution logic.

## Rules

- Prefer explicit exported return types for shared helpers.
- Keep domain values centralized; avoid stringly typed statuses outside schema or enum definitions.
- Changes here affect both apps, so update backend and frontend tests when contracts change.
