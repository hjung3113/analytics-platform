/** The rendered property rows of a detail panel (#4085): each is a `dl > div > dt + dd` group, `wide` when it spans the columns. */
export function fieldRows(root: ParentNode) {
  return Array.from(root.querySelectorAll<HTMLElement>('dl > div > dt'), term => ({
    label: term.textContent,
    column: term.parentElement?.dataset.fieldColumn,
    value: term.nextElementSibling?.tagName,
  }));
}

export const pairRow = (label: string) => ({ label, column: 'pair', value: 'DD' });
export const wideRow = (label: string) => ({ label, column: 'wide', value: 'DD' });
