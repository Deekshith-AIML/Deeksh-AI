/**
 * src/app/login/page.tsx
 * ----------------------
 * Sign-in route. Renders the shared AuthForm in sign-in mode under a
 * Suspense boundary (required for useSearchParams in static prerender).
 */

'use client';

import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import AuthForm from '@/components/AuthForm';

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-dvh items-center justify-center bg-canvas">
          <Loader2 className="h-6 w-6 animate-spin text-muted" aria-hidden="true" />
        </main>
      }
    >
      <AuthForm initialMode="sign-in" />
    </Suspense>
  );
}
