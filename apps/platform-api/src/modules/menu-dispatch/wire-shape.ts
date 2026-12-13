// WireDrift reads the inferred Actual type and assumes the value is a member of it;
// recorded limits (L1-L5) and the reopen stop rule live in docs/architecture/platform-api/api/eqv.md.
// The phantom input follows the registered spec through inference and is absent at runtime.
export type WithWireInput<Spec, Input> = Spec & { readonly _wireInput?: Input };

type IsAny<T> = 0 extends 1 & T ? true : false;

// JSON drops symbol keys and keys whose value is only ever undefined; every other key can reach the wire.
// A required never can come from an intersection of conflicting overwrite types.
type WireKeys<A> = {
  [K in keyof A]-?: K extends symbol ? never
    : IsAny<A[K]> extends true ? K
      : [A[K]] extends [never] ? K
        : [A[K]] extends [undefined] ? never : K;
}[keyof A];

type Element<T> = T extends readonly (infer E)[] ? E : never;
type ObjectMember<T> = T extends readonly unknown[] ? never : T extends object ? T : never;

type KeyDrift<T, A, Path extends string> = {
  [K in WireKeys<A>]: K extends keyof T
    ? [A[K]] extends [never] ? `${Path}.${K & (string | number)}: never` : Drift<T[K], A[K], `${Path}.${K & (string | number)}`>
    : `${Path}.${K & (string | number)}`;
}[WireKeys<A>];

// One verdict per declared member A is assignable to: `true` when that member declares every wire key of A.
type MemberVerdict<T, A, Path extends string> =
  T extends unknown ? [A] extends [T] ? [KeyDrift<T, A, Path>] extends [never] ? true : KeyDrift<T, A, Path> : never : never;

type ObjectDrift<T, A, Path extends string> =
  [MemberVerdict<T, A, Path>] extends [never]
    ? T extends unknown ? KeyDrift<T, A, Path> : never // assignable only member-by-member: every member must declare the key
    : true extends MemberVerdict<T, A, Path> ? never : Exclude<MemberVerdict<T, A, Path>, true>;

type Drift<E, A, Path extends string> =
  unknown extends E ? never // declared open: `unknown` or `any`
    : IsAny<A> extends true ? `${Path}: any`
        : A extends readonly (infer AE)[] ? [Element<E>] extends [never] ? `${Path}: array` : Drift<Element<E>, AE, `${Path}[]`>
          : A extends object ? [ObjectMember<E>] extends [never] ? `${Path}: object` : ObjectDrift<ObjectMember<E>, A, Path>
            : never;

/** `never` when every value of Actual serializes to a value of Expected with no undeclared key; otherwise the offending paths. */
export type WireDrift<Expected, Actual> =
  [Actual] extends [never] ? '<never>'
    : [Actual] extends [Expected] ? Drift<Expected, Actual, ''> : '<not assignable>';

declare const wireDrift: unique symbol;

export type ClosedWire<Expected, Actual> =
  IsAny<Actual> extends true ? never
    : [WireDrift<Expected, Actual>] extends [never] ? Expected : { [wireDrift]: WireDrift<Expected, Actual> };
