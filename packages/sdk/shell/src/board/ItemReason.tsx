/** The label of a menu item and, on a second line, why the item is off. The item names `id` in its `aria-describedby`. */
export function ItemReason({ label, reason, id }: { label: string; reason: string | null; id: string }) {
  return <span className="grid">{label}{reason !== null && <span id={id} className="max-w-72 break-keep text-tiny text-text-muted">{reason}</span>}</span>;
}
