import { AREA_REPORT_COPY as AREA_COPY } from '../../../lib/copy/area-report';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@ap/ui';
import type { useVocAreaChoices } from '../hooks/useVocAreaChoices';

const ALL = 'all';

/**
 * Single-select Analytics Area filter shared by the Inbox and Triage toolbars
 * (mirrors the Coverage Area select). `value` is the URL `filter.analytics_area`:
 * absent = all areas, `unset` = VOCs without an area, otherwise an area id.
 */
export function VocAreaFilterSelect({
  value,
  choices: { offered, systemNames },
  onChange,
}: {
  value: string | undefined;
  choices: ReturnType<typeof useVocAreaChoices>;
  /** `undefined` clears the filter. */
  onChange: (next: string | undefined) => void;
}) {
  const showSystemName = new Set(offered.map((item) => item.managed_system_id)).size > 1;

  return (
    <Select
      value={value ?? ALL}
      onValueChange={(next) => {
        onChange(next === ALL ? undefined : next);
      }}
    >
      <SelectTrigger aria-label="분석 영역" density="compact" className="w-48">
        <SelectValue placeholder={AREA_COPY.allAreas} />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value={ALL}>{AREA_COPY.allAreas}</SelectItem>
          <SelectItem value="unset">{AREA_COPY.unset}</SelectItem>
          {offered.map((item) => (
            <SelectItem key={item.id} value={item.id}>
              {item.name}
              {showSystemName ? ` · ${systemNames.get(item.managed_system_id)}` : ''}
              {item.archived_at ? ` · ${AREA_COPY.archived}` : ''}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
