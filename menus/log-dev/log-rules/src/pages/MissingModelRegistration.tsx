import { menuPermission } from '@ap/contracts';
import { MissingModelRegistration as RegistrationAction } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { PlatformLink, useI18n, usePlatform } from '@ap/kernel';

export function MissingModelRegistration({ emptyText }: { emptyText?: string }) {
  const platform = usePlatform();
  const { tx } = useI18n();
  return <RegistrationAction navigation={platform} toPermission={menuPermission} Link={PlatformLink} tx={tx} emptyText={emptyText} />;
}
