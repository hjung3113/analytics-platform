import { expectTypeOf, it } from 'vitest';

import type { ClosedWire, WireDrift } from '../wire-shape.js';

it('accepts exact plain, nested, array, optional and discriminated-union wire shapes', () => {
  type Plain = { id: string; count: number };
  expectTypeOf<Plain>().toExtend<ClosedWire<Plain, Plain>>();

  type Nested = { meta: { tag: string }; rows: { key: string }[]; note?: { text: string } };
  expectTypeOf<Nested>().toExtend<ClosedWire<Nested, Nested>>();

  type Discriminated =
    | { computable: false; reason: 'no_spec' | 'no_catalog'; ambiguousKeys?: string[] | undefined }
    | { computable: true; total: number; rows: { key: string }[] };
  type InferredUnion =
    | { computable: false; reason: 'no_spec'; total?: undefined; rows?: undefined; ambiguousKeys?: undefined }
    | { computable: false; reason: 'no_catalog'; ambiguousKeys: string[]; total?: undefined; rows?: undefined }
    | { computable: true; total: number; rows: { key: string }[]; reason?: undefined; ambiguousKeys?: undefined };
  expectTypeOf<InferredUnion>().toExtend<ClosedWire<Discriminated, InferredUnion>>();

  type IntersectedUnion = { modelId: string } & ({ computable: false; reason: 'no_spec' } | { computable: true; total: number });
  type IntersectedActual =
    | { modelId: string; computable: false; reason: 'no_spec'; total?: undefined }
    | { modelId: string; computable: true; total: number; reason?: undefined };
  expectTypeOf<IntersectedActual>().toExtend<ClosedWire<IntersectedUnion, IntersectedActual>>();
});

it('rejects value-bearing extra keys and accepts undefined-only extra keys', () => {
  type Plain = { id: string };
  type PlainExtra = { id: string; extra: number };
  expectTypeOf<PlainExtra>().not.toExtend<ClosedWire<Plain, PlainExtra>>();

  type PlainRequiredUndefined = { id: string; extra: undefined };
  expectTypeOf<PlainRequiredUndefined>().toExtend<ClosedWire<Plain, PlainRequiredUndefined>>();

  type PlainOptionalUndefined = { id: string; extra?: undefined };
  expectTypeOf<PlainOptionalUndefined>().toExtend<ClosedWire<Plain, PlainOptionalUndefined>>();

  type StandaloneWithPayload = { id: string; payload: { value: number } };
  type StandaloneOptionalUndefined = { id: string; payload: { value: number }; unexpected?: undefined };
  expectTypeOf<StandaloneOptionalUndefined>().toExtend<ClosedWire<StandaloneWithPayload, StandaloneOptionalUndefined>>();

  type Nested = { meta: { tag: string } };
  type NestedExtra = { meta: { tag: string; extra: boolean } };
  expectTypeOf<NestedExtra>().not.toExtend<ClosedWire<Nested, NestedExtra>>();

  type List = { rows: { key: string }[] };
  type ListExtra = { rows: { key: string; extra: string }[] };
  expectTypeOf<ListExtra>().not.toExtend<ClosedWire<List, ListExtra>>();

  type ArrayOrString = { key: string }[] | string;
  type ArrayExtra = { key: string; extra: string }[];
  expectTypeOf<ArrayExtra>().not.toExtend<ClosedWire<ArrayOrString, ArrayExtra>>();

  type WithOptional = { id: string; note?: { text: string } };
  type OptionalInnerExtra = { id: string; note?: { text: string; extra: number } };
  type OptionalOuterExtra = { id: string; note?: { text: string }; extra?: number };
  expectTypeOf<OptionalInnerExtra>().not.toExtend<ClosedWire<WithOptional, OptionalInnerExtra>>();
  expectTypeOf<OptionalOuterExtra>().not.toExtend<ClosedWire<WithOptional, OptionalOuterExtra>>();

  type Discriminated =
    | { computable: false; reason: 'no_spec' }
    | { computable: true; total: number };
  type BranchExtra =
    | { computable: false; reason: 'no_spec'; extra: 1 }
    | { computable: true; total: number };
  expectTypeOf<BranchExtra>().not.toExtend<ClosedWire<Discriminated, BranchExtra>>();

  type StandaloneAgainstUnion = { computable: false; reason: 'no_spec'; unexpected?: undefined };
  expectTypeOf<StandaloneAgainstUnion>().toExtend<ClosedWire<Discriminated, StandaloneAgainstUnion>>();

  type UnionAgainstPlain = { id: string; extra?: undefined } | { id: string };
  expectTypeOf<UnionAgainstPlain>().toExtend<ClosedWire<Plain, UnionAgainstPlain>>();
});

it('accepts optional undefined keys that have no value-bearing union member', () => {
  type Expected = { ok: true; value: string } | { ok: false; value: number };
  type OneMember =
    | { ok: true; value: string; unexpected?: undefined }
    | { ok: false; value: number };
  type BothMembers =
    | { ok: true; value: string; unexpected?: undefined }
    | { ok: false; value: number; unexpected?: undefined };

  expectTypeOf<OneMember>().toExtend<ClosedWire<Expected, OneMember>>();
  expectTypeOf<BothMembers>().toExtend<ClosedWire<Expected, BothMembers>>();
});

it('rejects an actual type that is not assignable to any union branch, including decomposed unions with extra keys', () => {
  type Discriminated =
    | { computable: false; reason: 'no_spec' }
    | { computable: true; total: number };
  type Unrelated = { other: string };
  type WrongDiscriminant = { computable: 'maybe'; reason: 'no_spec' };
  expectTypeOf<Unrelated>().not.toExtend<ClosedWire<Discriminated, Unrelated>>();
  expectTypeOf<WrongDiscriminant>().not.toExtend<ClosedWire<Discriminated, WrongDiscriminant>>();

  type SameShapeBranches = { ok: true; value: string } | { ok: false; value: string };
  type DecomposedWithExtra = { ok: boolean; value: string; extra: number };
  expectTypeOf<DecomposedWithExtra>().not.toExtend<ClosedWire<SameShapeBranches, DecomposedWithExtra>>();

  type SplitBranches = { ok: true; a: string } | { ok: false; b: number };
  type DecomposedMerged = { ok: boolean; a: string; b: number };
  expectTypeOf<DecomposedMerged>().not.toExtend<ClosedWire<SplitBranches, DecomposedMerged>>();
});

type JsonParseResult = ReturnType<typeof JSON.parse>;
type Id = { id: string };
type Decision = { ok: true; total: number } | { ok: false; reason: string };
type Row = { k: string };
type ExtraRow = Row & { x: 1 };

it('accepts undefined-only union padding and rejects keys that can have a value', () => {
  type Padded = { ok: true; total: number; reason?: undefined } | { ok: false; reason: string; total?: undefined };
  type AnyPadding = { ok: true; total: number } | { ok: false; reason: string; total?: JsonParseResult };
  expectTypeOf<WireDrift<Decision, Padded>>().toBeNever(); // 1
  expectTypeOf<WireDrift<Id, { id: string; x: string | undefined }>>().toEqualTypeOf<'.x'>(); // 2
  expectTypeOf<WireDrift<Decision, AnyPadding>>().toEqualTypeOf<'.total'>(); // 3
});

it('reports extra keys at their actual depth', () => {
  expectTypeOf<WireDrift<Id, { id: string; extra: number }>>().toEqualTypeOf<'.extra'>(); // 4
  expectTypeOf<WireDrift<{ m: { t: string } }, { m: { t: string; x: 1 } }>>().toEqualTypeOf<'.m.x'>(); // 5
});

it('reports an undeclared key overwritten by Object.assign', () => {
  const _receipt = Object.assign({ id: 'id', extra: 'old' }, { extra: 1 });

  expectTypeOf<typeof _receipt.extra>().toBeNever();
  expectTypeOf<WireDrift<Id, typeof _receipt>>().toEqualTypeOf<'.extra'>();
});

it('reports a declared key overwritten to never by Object.assign', () => {
  const _receipt = Object.assign({ id: 'id' }, { id: 1 });

  expectTypeOf<typeof _receipt.id>().toBeNever();
  expectTypeOf<WireDrift<Id, typeof _receipt>>().toEqualTypeOf<'.id: never'>();
});

it('reports a declared key whose nested value has a key overwritten to never', () => {
  type WithMeta = { id: string; meta: { tag: string } };
  const _receipt = { id: 'id', meta: Object.assign({ tag: 'ok', extra: null }, { extra: 1 }) };

  expectTypeOf<WireDrift<WithMeta, typeof _receipt>>().toEqualTypeOf<'.meta: never'>();
});

it('reports an object or array intersection on a declared primitive or object key', () => {
  type Receipt = { id: string; templateId: string };
  type WithMeta = { id: string; meta: { tag: string } };

  expectTypeOf<WireDrift<Receipt, { id: string; templateId: string & { secret: number } }>>().toEqualTypeOf<'.templateId: object'>();
  expectTypeOf<WireDrift<Receipt, { id: string; templateId: string & { secret: number }[] }>>().toEqualTypeOf<'.templateId: array'>();
  expectTypeOf<WireDrift<WithMeta, { id: string; meta: { tag: string } & { secret: number }[] }>>().toEqualTypeOf<'.meta: array'>();
});

it('accepts an empty array literal inferred as never[]', () => {
  expectTypeOf<WireDrift<{ rows: Id[] }, { rows: never[] }>>().toBeNever();
});

it('accepts an optional never key because its indexed value is undefined', () => {
  type Receipt = Id & { extra?: never };

  expectTypeOf<Receipt['extra']>().toEqualTypeOf<undefined>();
  expectTypeOf<WireDrift<Id, Receipt>>().toBeNever();
});

it('checks keys against compatible union members', () => {
  type SameShapeBranches = { ok: true; v: string } | { ok: false; v: string };
  type Overlap = { a: number; b: number };
  type DecisionWithSiblingKey = { k: 'a'; x: number } | { k: 'b'; x: number; y: number };
  expectTypeOf<WireDrift<SameShapeBranches, { ok: boolean; v: string; x: number }>>().toEqualTypeOf<'.x'>(); // 6
  expectTypeOf<WireDrift<{ a: number } | Overlap, Overlap>>().toBeNever(); // 7
  expectTypeOf<WireDrift<DecisionWithSiblingKey, { k: 'a'; x: number; y: number }>>().toEqualTypeOf<'.y'>(); // 8
});

it('reports any at closed primitive and array positions', () => {
  expectTypeOf<WireDrift<Id, { id: JsonParseResult }>>().toEqualTypeOf<'.id: any'>(); // 9a
  expectTypeOf<WireDrift<{ rows: Row[] }, { rows: JsonParseResult }>>().toEqualTypeOf<'.rows: any'>(); // 9b
});

it('reports path drift inside arrays and array union members', () => {
  expectTypeOf<WireDrift<{ rows: Row[] }, { rows: ExtraRow[] }>>().toEqualTypeOf<'.rows[].x'>(); // 10
  expectTypeOf<WireDrift<Row[] | string, ExtraRow[]>>().toEqualTypeOf<'[].x'>(); // 11
});

it('rejects never and nonassignable inputs', () => {
  expectTypeOf<WireDrift<Id, never>>().toEqualTypeOf<'<never>'>(); // 12
  expectTypeOf<WireDrift<{ id: string; n: number }, Id>>().toEqualTypeOf<'<not assignable>'>(); // 13
});

it('checks values under index signatures', () => {
  type Map = Record<string, Row>;
  type ExtraMap = Record<string, ExtraRow>;
  expectTypeOf<WireDrift<Map, ExtraMap>>().toEqualTypeOf<`.${string}.x`>(); // 14a
  expectTypeOf<WireDrift<{ m: Map }, { m: ExtraMap }>>().toEqualTypeOf<`.m.${string}.x`>(); // 14b
});

it('accepts a property declared unknown', () => {
  expectTypeOf<WireDrift<{ m: unknown }, { m: JsonParseResult }>>().toBeNever(); // 15
});

it('rejects a top-level any via ClosedWire', () => {
  expectTypeOf<JsonParseResult>().not.toExtend<ClosedWire<Id, JsonParseResult>>(); // 16
});
