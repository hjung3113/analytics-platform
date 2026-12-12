import type { ComponentPropsWithRef, ComponentType } from 'react';
import { Button } from '@ap/ui';
import type { HostText } from '../../lib/host/host-text';
import { projectText } from './messages';

const projectManage = 'lifecycle:project-manage';
const label = { ko: '찾는 모델이 없으면 새로 등록', en: 'Register a new model if none matches' };
const unavailable = { ko: '모델 등록 화면을 열 수 없습니다.', en: 'The model registration screen is unavailable.' };

type Navigation<Permission> = {
  can(permission: Permission): boolean;
  resolveLink(menuId: string, options: { page: { register: string }; returnTo: boolean }): { kind: string; href: string | null; allowed: boolean };
};

function RegistrationAction<Permission>({ navigation, toPermission, Link, tx }: RegistrationProps<Permission>) {
  const target = navigation.resolveLink('log-models', { page: { register: 'new' }, returnTo: true });
  if (target.kind === 'none') return null;
  const canRegister = navigation.can(toPermission(projectManage));
  if (canRegister && target.allowed && target.href) {
    return <Button asChild size="sm" variant="secondary" wrapText><Link href={target.href}>{tx(label)}</Link></Button>;
  }
  return <Button type="button" size="sm" variant="secondary" wrapText disabled disabledReason={tx(canRegister ? unavailable : projectText.projectPermission)}>{tx(label)}</Button>;
}

type RegistrationProps<Permission> = {
  navigation: Navigation<Permission>;
  toPermission(id: typeof projectManage): Permission;
  Link: ComponentType<ComponentPropsWithRef<'a'> & { href: string }>;
  tx(text: HostText): string;
  emptyText?: string;
};

export function MissingModelRegistration<Permission>({ emptyText, ...props }: RegistrationProps<Permission>) {
  if (emptyText === undefined) return <RegistrationAction {...props} />;
  return <div className="grid justify-items-start gap-2 px-3 py-2">
    <p role="status" className="text-sm text-text-muted">{emptyText}</p>
    <RegistrationAction {...props} />
  </div>;
}
