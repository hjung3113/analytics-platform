import { useContext } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { isCapability, isDeclaredCapabilityId } from '@ap/feature-shared';
import { PERMISSION_REVIEW_TEXT as COPY } from '../../../lib/copy/admin-permissions';
import { useHostSeam } from '../../../lib/host/host-seam';
import { useDeclaredCapabilities } from '../../../lib/api/declared-capabilities';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';

/**
 * ADR-0157 decision 9: a declared capability's display name from the server read (plain text), or its id until the read
 * is loaded. Mounted only for a declared-prefix name, so platform rows never issue the read.
 */
export function DeclaredCapabilityName({ id, showFullLabelOnHover = false }: { id: string; showFullLabelOnHover?: boolean }) {
  const declared = useDeclaredCapabilities();
  const { lang = 'ko' } = useHostSeam();
  const label = getCapabilityDisplayLabel(id, declared, lang);
  return <span title={showFullLabelOnHover ? label : undefined}>{label}</span>;
}

export function ReviewCapabilityName({ id }: { id: string }) {
  const queryClient = useContext(QueryClientContext);
  const { lang = 'ko' } = useHostSeam();
  if (isDeclaredCapabilityId(id)) {
    return queryClient ? <DeclaredCapabilityName id={id} showFullLabelOnHover /> : getCapabilityDisplayLabel(id, [], lang);
  }
  return isCapability(id) ? getCapabilityDisplayLabel(id, [], lang) : COPY.unknownCapability[lang];
}
