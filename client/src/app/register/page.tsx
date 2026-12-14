/**
 * src/app/register/page.tsx
 * -------------------------
 * Create-account route. Renders the shared AuthForm in sign-up mode
 * under a Suspense boundary (required for useSearchParams).
 */

'use client';

import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import AuthForm from '@/components/AuthForm';

export default function RegisterPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-dvh items-center justify-center bg-canvas">
          <Loader2 className="h-6 w-6 animate-spin text-muted" aria-hidden="true" />
        </main>
      }
    >
      <AuthForm initialMode="sign-up" />
    </Suspense>
  );
}
