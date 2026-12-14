import { useLayoutEffect } from 'react';
import { PlatformPage } from '@ap/components';
import { PermissionRequestsScreen } from '@ap/feature-screens/global-screens';
import { FeatureBridge } from '@ap/feature-bridge';
import { useI18n, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { FormSurfaceHost, type FormSurfaceGuardProps } from '@ap/ui';

function PermissionRequestFormGuard({ dirty, onRequest, onDiscard, attachRelease }: FormSurfaceGuardProps) {
  // These page keys identify the mounted draft. Switching tabs leaves that draft in place.
  const release = useUnsavedGuard(dirty, {
    leaves: { pageKeys: ['permissionGroup', 'capability', 'managedSystem', 'returnTo'] },
    kind: 'form',
    onRequest,
    onDiscard,
  });
  useLayoutEffect(() => {
    attachRelease(release);
    return () => attachRelease(null);
  }, [attachRelease, release]);
  return null;
}

/** 권한 요청 (ADR-0070 decision 8, ADR-0071): the feature screens' requester page through the bridge; the title is the manifest label. Approval stays the feature screens' admin screen. */
export default function PermissionRequests() {
  const { lang } = useI18n();
  const { pageParam, setPage, absoluteUrl, linkTo, registry } = usePlatform();
  const tab = pageParam('tab') === 'history' ? 'history' : 'request';
  const permissionGroup = pageParam('permissionGroup');
  const capability = pageParam('capability');
  const managedSystem = pageParam('managedSystem');
  const returnTo = registry.safeReturnTo(pageParam('returnTo'));
  return <PlatformPage showReturnRow={false}>
    <FeatureBridge>
      <FormSurfaceHost lang={lang} Guard={PermissionRequestFormGuard}>
        <PermissionRequestsScreen
          tabs={{ active: tab, onChange: next => setPage({ tab: next === 'history' ? next : null }) }}
          {...(permissionGroup !== null ? { permissionGroup } : {})}
          {...(capability !== null ? { initialCapability: capability } : {})}
          {...(managedSystem !== null ? { initialManagedSystemId: managedSystem } : {})}
          {...(returnTo !== null ? { returnTo } : {})}
          groupLink={id => absoluteUrl(linkTo('permission-requests', { page: { permissionGroup: id } }))}
        />
      </FormSurfaceHost>
    </FeatureBridge>
  </PlatformPage>;
}
