import { useState } from 'react';
import { Button, Input } from '@ap/ui';
import type { Page, ProtectedLifecycleApi } from './contracts';
import { Choice, Disclosure, ReadView } from './presentation';
import { sharedText } from './messages';
import { useHostText } from '../../lib/host/host-text';

/** Search and page the existing authorized catalog; never enumerate an entire catalog for a filter. */
export function CatalogChoice({ useRead, name, label, value, onChange }: { useRead: ProtectedLifecycleApi['useSharedRead']; name: 'vendors' | 'processes'; label: string; value: string; onChange(value: string): void }) {
  const { tx } = useHostText();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const data = useRead<Page<{ id: string; name: string }>>(name, { q: q || null, page, pageSize: 25 });
  return <Disclosure label={`${label}${value !== 'all' ? tx(sharedText.catalogActive) : ''}`}><div className="mt-2 grid gap-2"><Input inputSize="toolbar" aria-label={tx(sharedText.catalogSearch(label))} value={q} onChange={e => { setQ(e.target.value); setPage(0); }} /><ReadView query={data}>{d => <><Choice label={label} value={value} onChange={onChange} options={[[ 'all', tx(sharedText.all) ], ...(value !== 'all' && !d.rows.some(r => r.id === value) ? [[value, tx(sharedText.catalogSelected)] as const] : []), ...d.rows.map(r => [r.id, r.name] as const)]} /><div className="flex gap-2"><Button variant="secondary" size="toolbar" disabled={page === 0} onClick={() => setPage(p => p - 1)}>{tx(sharedText.catalogPrev(label))}</Button><Button variant="secondary" size="toolbar" disabled={(page + 1) * 25 >= d.total} onClick={() => setPage(p => p + 1)}>{tx(sharedText.catalogNext(label))}</Button></div></>}</ReadView></div></Disclosure>;
}
