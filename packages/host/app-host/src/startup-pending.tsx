import { Alert, AlertDescription, AlertTitle, Button } from '@ap/ui';

/**
 * Fixed-copy waiting screen for a slow assembly (#3559, owner's variant A). It holds the place, width and shape of the
 * failure screens (`StartupFailure`, an assembly's own unavailable screen), so whichever settles replaces it without a jump.
 * No Kernel and no i18n exist yet at this point: `@ap/ui` parts and fixed Korean copy only, like `StartupFailure`.
 */
export function StartupPending() {
  return (
    <main aria-busy="true" className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
      <Alert role="status">
        <AlertTitle>서버에 연결하는 중입니다</AlertTitle>
        <AlertDescription>응답을 기다리고 있습니다. 연결되지 않으면 이 자리에 안내가 나옵니다.</AlertDescription>
      </Alert>
      <Button loading>연결하는 중</Button>
    </main>
  );
}
