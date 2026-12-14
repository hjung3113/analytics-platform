import { describe, expect, it } from 'vitest';
import {
  disambiguateLabels,
  disambiguatePersonLabels,
  personFallbackLabel,
  personLabel,
  personLoginId,
  type GroupMember,
  type PersonLabelOption,
} from '@ap/contracts';

const SEED = 0x40854198;
const TRIALS = 3000;

const IDS = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
  '55555555-5555-4555-8555-555555555555',
  '66666666-6666-4666-8666-666666666666',
] as const;

const OTHER_UUID = '99999999-9999-4999-8999-999999999999';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function shuffledOrder(rng: () => number, length: number): number[] {
  const order = Array.from({ length }, (_, index) => index);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = order[i]!;
    order[i] = order[j]!;
    order[j] = tmp;
  }
  return order;
}

function comparisonKey(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function readableName(value: string | null | undefined, id: string): string | undefined {
  const text = value?.trim();
  if (!text || UUID_RE.test(text) || text === id.trim()) return undefined;
  return text;
}

const NFC_NAME = '김민수';
const NFD_NAME = NFC_NAME.normalize('NFD');
const NFC_LOGIN = '가';
const NFD_LOGIN = NFC_LOGIN.normalize('NFD');

const BASE_NAMES = [
  'Kim Lee',
  'Kim  Lee',
  '  Kim Lee  ',
  'Kim Park',
  'Kim',
  'kim',
  'Alice',
  'alice',
  NFC_NAME,
  NFD_NAME,
  'alice@corp-a.test',
  '김민수 · minsu@corp-a.test',
  '',
  '   ',
  OTHER_UUID,
] as const;

const AFFILIATIONS = [
  '',
  '   ',
  'Fab1',
  'Fab 1',
  'Fab  1',
  'Fab2',
  '생산',
  '생산'.normalize('NFD'),
  OTHER_UUID,
] as const;

const LOGIN_LOCALS = [
  'alice',
  'Alice',
  'ALICE',
  'a b',
  'a  b',
  NFC_LOGIN,
  NFD_LOGIN,
  'minsu',
  'MinSu',
  'other',
] as const;

const DOMAINS = ['corp-a.test', 'corp-b.test', 'corp-c.test'] as const;

function memberBaseText(member: GroupMember): string {
  const name = personFallbackLabel({ id: member.userId, displayName: member.displayName });
  const affiliation = personFallbackLabel({
    id: member.userId,
    displayName: member.affiliation,
    unavailableText: '',
  });
  return affiliation ? `${name} (${affiliation})` : name;
}

function generateMemberList(rng: () => number): GroupMember[] {
  const count = 2 + Math.floor(rng() * 6);
  const list: GroupMember[] = [];
  for (let i = 0; i < count; i += 1) {
    const reuseId = list.length > 0 && rng() < 0.3;
    const userId = reuseId ? pick(rng, list).userId : pick(rng, IDS);
    let displayName: string;
    const roll = rng();
    if (list.length > 0 && roll < 0.25) {
      const target = pick(rng, list);
      const targetBase = memberBaseText(target);
      displayName = `${targetBase} · ${target.userId}`;
    } else if (roll < 0.35) {
      displayName = userId;
    } else {
      displayName = pick(rng, BASE_NAMES);
    }
    const affiliation = rng() < 0.1 ? userId : pick(rng, AFFILIATIONS);
    list.push({ userId, displayName, affiliation });
  }
  return list;
}

function generateRecipientList(rng: () => number, allowDuplicateIds: boolean): PersonLabelOption[] {
  const count = allowDuplicateIds ? 2 + Math.floor(rng() * 6) : 2 + Math.floor(rng() * (IDS.length - 1));
  const idOrder = shuffledOrder(rng, IDS.length);
  const list: PersonLabelOption[] = [];
  for (let i = 0; i < count; i += 1) {
    const reuseId = allowDuplicateIds && list.length > 0 && rng() < 0.25;
    const id = reuseId ? pick(rng, list).id : allowDuplicateIds ? pick(rng, IDS) : IDS[idOrder[i]!]!;
    if (rng() < 0.15) {
      const fixedTexts = [
        'Sync Bot · 시스템 Actor',
        'Kim Lee · alice',
        'alice@corp-a.test',
      ];
      list.push({ id, text: pick(rng, fixedTexts) });
      continue;
    }
    const emailRoll = rng();
    let email: string | undefined;
    if (emailRoll < 0.12) {
      email = '';
    } else if (emailRoll < 0.18) {
      email = undefined;
    } else if (emailRoll < 0.28) {
      email = `${id}@${pick(rng, DOMAINS)}`;
    } else if (emailRoll < 0.34) {
      email = `@${pick(rng, DOMAINS)}`;
    } else {
      email = `${pick(rng, LOGIN_LOCALS)}@${pick(rng, DOMAINS)}`;
    }

    let displayName: string | undefined;
    const nameRoll = rng();
    if (list.length > 0 && nameRoll < 0.22) {
      const target = pick(rng, list);
      if (target.text !== undefined) {
        displayName = `${target.text} · ${target.id}`;
      } else {
        const targetName = personFallbackLabel({
          id: target.id,
          displayName: target.displayName,
          email: target.email,
        });
        const targetLogin = personLoginId(target.email);
        const targetEmail = (target.email ?? '').trim();
        const targetPiece =
          rng() < 0.5 && targetEmail
            ? `${targetName} · ${targetEmail}`
            : targetLogin && targetLogin !== targetName
              ? `${targetName} · ${targetLogin}`
              : targetName;
        displayName = rng() < 0.5 ? targetPiece : `${targetPiece} · ${target.id}`;
      }
    } else if (nameRoll < 0.3) {
      displayName = id;
    } else if (nameRoll < 0.38) {
      displayName = undefined;
    } else {
      displayName = pick(rng, BASE_NAMES);
    }

    list.push({ id, displayName, email });
  }
  return list;
}

function assertEmailRule(list: readonly PersonLabelOption[], labels: readonly string[], trial: number): void {
  const parsed = list.map((entry) => {
    if (entry.text !== undefined) {
      return { kind: 'fixed' as const, id: entry.id, text: entry.text };
    }
    const explicit = readableName(entry.displayName, entry.id);
    const loginId = personLoginId(entry.email);
    const name = explicit ?? loginId ?? '이름 확인 불가';
    return {
      kind: 'person' as const,
      id: entry.id,
      name,
      nameKey: comparisonKey(name),
      nameIsLoginFallback: explicit === undefined && loginId !== undefined,
      loginId,
      loginKey: loginId?.toLowerCase(),
      trimmedEmail: (entry.email ?? '').trim(),
    };
  });

  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i]!;
    if (item.kind !== 'person') continue;
    const hasMatchingPeer =
      item.loginKey !== undefined &&
      item.trimmedEmail !== '' &&
      parsed.some(
        (other) =>
          other.kind === 'person' &&
          other.id !== item.id &&
          other.loginKey === item.loginKey &&
          (item.nameIsLoginFallback && other.nameIsLoginFallback
            ? item.name.toLowerCase() === other.name.toLowerCase()
            : item.nameKey === other.nameKey),
      );

    const baseWithoutEmail =
      item.loginId === undefined || item.loginId === item.name
        ? item.name
        : `${item.name} · ${item.loginId}`;
    const baseWithEmail =
      item.trimmedEmail === ''
        ? baseWithoutEmail
        : item.trimmedEmail === item.name || item.name === item.loginId
          ? item.trimmedEmail
          : `${item.name} · ${item.trimmedEmail}`;
    const expectedBase = hasMatchingPeer ? baseWithEmail : baseWithoutEmail;
    const actual = labels[i]!;
    if (actual !== expectedBase && actual !== `${expectedBase} · ${item.id}`) {
      expect.fail(
        `seed=0x${SEED.toString(16)} trial=${trial}: email rule mismatch at index ${i}\n` +
          `hasMatchingPeer=${String(hasMatchingPeer)} expectedBase=${JSON.stringify(expectedBase)} actual=${JSON.stringify(actual)}\n` +
          `entry=${JSON.stringify(list[i])}\nlist=${JSON.stringify(list)}`,
      );
    }
  }
}

describe('generated-input properties for shared label helpers', () => {
  it('never gives different IDs equal comparison keys in personLabel and matches disambiguateLabels across generated lists', () => {
    const rng = createRng(SEED);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const list = generateMemberList(rng);
      const entries = list.map((member) => ({ id: member.userId, text: memberBaseText(member) }));
      const coreLabels = disambiguateLabels(entries);
      const labels = list.map((member) => personLabel(member, list));
      expect(labels).toEqual(coreLabels);

      const seen = new Map<string, { id: string; text: string }>();
      const initialKeys = entries.map((entry) => comparisonKey(entry.text));
      const finalKeys = coreLabels.map((text) => comparisonKey(text));
      for (let i = 0; i < list.length; i += 1) {
        const key = finalKeys[i]!;
        const existing = seen.get(key);
        if (existing && existing.id !== list[i]!.userId) {
          expect.fail(
            `seed=0x${SEED.toString(16)} trial=${trial}: different IDs share comparison key ${JSON.stringify(key)}\n` +
              `first=${JSON.stringify(existing)} second=${JSON.stringify({ id: list[i]!.userId, text: labels[i] })}\n` +
              `list=${JSON.stringify(list)}`,
          );
        }
        seen.set(key, { id: list[i]!.userId, text: labels[i]! });

        if (coreLabels[i] !== entries[i]!.text) {
          const baseKey = initialKeys[i]!;
          const hasOtherIdPeer = entries.some(
            (other, j) =>
              other.id !== entries[i]!.id &&
              (initialKeys[j] === baseKey || finalKeys[j] === baseKey),
          );
          if (!hasOtherIdPeer) {
            expect.fail(
              `seed=0x${SEED.toString(16)} trial=${trial}: entry ${i} was extended without a different-ID collision\n` +
                `entry=${JSON.stringify(entries[i])} label=${JSON.stringify(coreLabels[i])}\n` +
                `entries=${JSON.stringify(entries)}`,
            );
          }
        }
      }
    }
  });

  it('keeps personLabel invariant under list reordering across generated lists', () => {
    const rng = createRng(SEED ^ 0x13579bdf);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const list = generateMemberList(rng);
      const labels = list.map((member) => personLabel(member, list));
      const order = shuffledOrder(rng, list.length);
      const permuted = order.map((index) => list[index]!);
      for (let p = 0; p < permuted.length; p += 1) {
        const origIndex = order[p]!;
        const permutedLabel = personLabel(permuted[p]!, permuted);
        if (permutedLabel !== labels[origIndex]) {
          expect.fail(
            `seed=0x${SEED.toString(16)} trial=${trial}: reordering changed personLabel for index ${origIndex}\n` +
              `before=${JSON.stringify(labels[origIndex])} after=${JSON.stringify(permutedLabel)}\n` +
              `list=${JSON.stringify(list)}\npermuted=${JSON.stringify(permuted)}`,
          );
        }
      }
    }
  });

  it('never gives different IDs equal comparison keys in disambiguatePersonLabels across generated lists', () => {
    const rng = createRng(SEED ^ 0x2468ace0);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const list = generateRecipientList(rng, true);
      const labels = disambiguatePersonLabels(list);
      expect(labels).toHaveLength(list.length);
      const seen = new Map<string, { id: string; text: string }>();
      for (let i = 0; i < list.length; i += 1) {
        const key = comparisonKey(labels[i]!);
        const existing = seen.get(key);
        if (existing && existing.id !== list[i]!.id) {
          expect.fail(
            `seed=0x${SEED.toString(16)} trial=${trial}: different IDs share comparison key ${JSON.stringify(key)}\n` +
              `first=${JSON.stringify(existing)} second=${JSON.stringify({ id: list[i]!.id, text: labels[i] })}\n` +
              `list=${JSON.stringify(list)}`,
          );
        }
        seen.set(key, { id: list[i]!.id, text: labels[i]! });
      }
    }
  });

  it('adds full email only when name and login ID both match another account across generated lists', () => {
    const rng = createRng(SEED ^ 0x9e3779b9);
    // Check distinct-ID lists first so login-ID comparison mismatches surface directly, then mixed-ID lists.
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const list = generateRecipientList(rng, trial >= TRIALS / 2);
      const labels = disambiguatePersonLabels(list);
      assertEmailRule(list, labels, trial);
    }
  });

  it('keeps disambiguatePersonLabels invariant under list reordering across generated lists', () => {
    const rng = createRng(SEED ^ 0x517cc1b7);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const list = generateRecipientList(rng, true);
      const labels = disambiguatePersonLabels(list);
      const order = shuffledOrder(rng, list.length);
      const permuted = order.map((index) => list[index]!);
      const permutedLabels = disambiguatePersonLabels(permuted);
      for (let p = 0; p < permuted.length; p += 1) {
        const origIndex = order[p]!;
        if (permutedLabels[p] !== labels[origIndex]) {
          expect.fail(
            `seed=0x${SEED.toString(16)} trial=${trial}: reordering changed disambiguatePersonLabels for index ${origIndex}\n` +
              `before=${JSON.stringify(labels[origIndex])} after=${JSON.stringify(permutedLabels[p])}\n` +
              `list=${JSON.stringify(list)}\npermuted=${JSON.stringify(permuted)}`,
          );
        }
      }
    }
  });
});
