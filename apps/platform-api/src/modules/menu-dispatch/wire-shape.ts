// The phantom input follows the registered spec through inference and is absent at runtime.
export type WithWireInput<Spec, Input> = Spec & { readonly _wireInput?: Input };

type ExtraKeys<Expected, Actual> =
  Actual extends readonly (infer Element)[]
    ? NonNullable<Expected> extends readonly (infer ExpectedElement)[] ? ExtraKeys<ExpectedElement, Element> : never
    : Actual extends object
      ? string extends keyof NonNullable<Expected> ? never : {
          [Key in keyof Actual]-?: Key extends keyof NonNullable<Expected>
            ? ExtraKeys<NonNullable<Expected>[Key], Actual[Key]>
            : Key;
        }[keyof Actual]
      : never;

declare const unexpectedWireKeys: unique symbol;

/** Check inferred objects before return annotations can hide keys, including keys contributed by spreads. */
export type ClosedWire<Expected, Actual> = Expected & (
  [ExtraKeys<Expected, Actual>] extends [never] ? unknown : { [unexpectedWireKeys]: ExtraKeys<Expected, Actual> }
);
