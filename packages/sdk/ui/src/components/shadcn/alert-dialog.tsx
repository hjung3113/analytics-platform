import { useOverlayVisible, withScopedOverlay } from '../TransientOverlayScope';
import { useDialogKeepsFocus } from '../useDialogKeepsFocus';
import { useDialogReturnFocus } from '../useDialogReturnFocus';
import { composePopupFocus } from '../../useFocusHome';
import * as AlertDialogPrimitive from '@radix-ui/react-dialog';
import * as React from 'react';
import { cn } from '../../utils/cn.js';
import { DIALOG_CONTENT_MOTION, SCRIM_MOTION } from '../../utils/motion.js';
import { isToastTarget } from '../../utils/toast-target.js';
import { buttonVariants } from '../Button.js';

export const AlertDialog: React.FC<AlertDialogPrimitive.DialogProps> = withScopedOverlay(AlertDialogPrimitive.Root, 'modal');
export const AlertDialogTrigger = AlertDialogPrimitive.Trigger;
export const AlertDialogPortal = AlertDialogPrimitive.Portal;

export const AlertDialogOverlay = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Overlay
    className={cn('fixed inset-0 z-50 bg-scrim-modal', SCRIM_MOTION, className)}
    {...props}
    ref={ref}
  />
));
AlertDialogOverlay.displayName = AlertDialogPrimitive.Overlay.displayName;

export const AlertDialogContent = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Content> & {
    // Stack over the command palette (z-60); only the Kernel leave confirmation needs this.
    above?: boolean;
  }
>(({ className, onInteractOutside, above = false, ...props }, ref) => {
  const visible = useOverlayVisible('modal');
  const returnFocus = useDialogReturnFocus(props);
  const content = useDialogKeepsFocus(ref);
  return visible ? (
  <AlertDialogPortal>
    <AlertDialogOverlay className={above ? 'z-70' : undefined} />
    <AlertDialogPrimitive.Content
      ref={content}
      role="alertdialog"
      className={cn(
        'fixed left-1/2 top-1/2 z-50 grid w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 border border-border-subtle bg-surface-card p-6 shadow-lg ap-query-loading-clear',
        DIALOG_CONTENT_MOTION,
        'sm:rounded-lg',
        above && 'z-70',
        className,
      )}
      {...props}
      {...composePopupFocus(props, { onCloseAutoFocus: returnFocus.onCloseAutoFocus })}
      onOpenAutoFocus={returnFocus.onOpenAutoFocus}
      onInteractOutside={(event) => {
        if (isToastTarget(event.target)) event.preventDefault();
        onInteractOutside?.(event);
      }}
    />
  </AlertDialogPortal>
) : null;
});
AlertDialogContent.displayName = AlertDialogPrimitive.Content.displayName;

export function AlertDialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex flex-col space-y-2 text-center sm:text-left', className)} {...props} />
  );
}
AlertDialogHeader.displayName = 'AlertDialogHeader';

export function AlertDialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', className)}
      {...props}
    />
  );
}
AlertDialogFooter.displayName = 'AlertDialogFooter';

export const AlertDialogTitle = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Title
    ref={ref}
    className={cn('text-lg font-semibold text-text-primary', className)}
    {...props}
  />
));
AlertDialogTitle.displayName = AlertDialogPrimitive.Title.displayName;

export const AlertDialogDescription = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Description
    ref={ref}
    className={cn('text-sm text-text-muted', className)}
    {...props}
  />
));
AlertDialogDescription.displayName = AlertDialogPrimitive.Description.displayName;

export const AlertDialogAction = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'destructive' }
>(({ className, variant, ...props }, ref) => (
  // Radix's alert-dialog Action/Cancel are DialogPrimitive.Close (#1324): the click closes the
  // dialog, a consumer onClick still runs first, and preventDefault keeps the dialog open.
  <AlertDialogPrimitive.Close
    ref={ref}
    className={cn(buttonVariants({ variant }), className)}
    {...props}
  />
));
AlertDialogAction.displayName = 'AlertDialogAction';

export const AlertDialogCancel = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Close
    ref={ref}
    className={cn(buttonVariants({ variant: 'outline' }), 'mt-2 sm:mt-0', className)}
    {...props}
  />
));
AlertDialogCancel.displayName = 'AlertDialogCancel';
