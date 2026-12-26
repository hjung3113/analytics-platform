import { useState } from 'react';
import type { SystemVocListParts } from '../VocPermissions';

/**
 * Stands in for the host's table and bar, which this package may not import (platform/systems assembles and tests the real ones).
 * It shows each part as plain controls and sends nothing: an approved confirmation is only written down.
 */
export function ListHost({ rows, status, onOpen, notice, bulk, hiddenCount = 0 }: SystemVocListParts & { hiddenCount?: number }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [answer, setAnswer] = useState('');
  return <section aria-label="목록">
    {status}
    <table><tbody>{rows.map(row => <tr key={row.key} aria-label={row.name}>
      <td><input type="checkbox" aria-label={`${row.name} 선택`} title={row.lockReason ?? undefined} disabled={row.lockReason !== null}
        checked={selected.includes(row.id)} onChange={event => setSelected(ids => event.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} /></td>
      <td>{row.voc}</td>
      <td><button type="button" aria-label={`${row.name} VOC 등록 설정, 현재 ${row.vocText}`} onClick={() => onOpen(row.id)} /></td>
    </tr>)}</tbody></table>
    {bulk.actions.map(({ mode, label }) => <button key={mode} type="button" onClick={() => void bulk.confirm(mode, selected, hiddenCount).then(yes => setAnswer(`${mode} ${yes}`))}>{label}</button>)}
    <p data-testid="answer">{answer}</p>
    {notice && <p>{notice}</p>}
  </section>;
}
