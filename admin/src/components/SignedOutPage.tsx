import type { ReactNode } from 'react';

/** The frame of the pages before sign-in: the icon over one narrow column. */
export function SignedOutPage({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg p-6">
      <div className="w-full max-w-sm">
        <img src="/admin/icon.svg" alt="" className="mx-auto mb-6 h-14 w-14" />
        {children}
      </div>
    </main>
  );
}
