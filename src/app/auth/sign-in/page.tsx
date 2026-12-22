/* eslint-disable @next/next/no-img-element */
import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { getCurrentUser } from '@/server/auth/server';
import {
  RETURNING_MEMBER_COOKIE,
  shouldAutoSignIn,
} from '@/utils/session-renewal';
import { isEmbeddedBrowser, signInErrorMessage } from '@/utils/sign-in-help';
import { AuthPanel } from '@/components/Profile/AuthPanel';
import { Card, CardContent } from '@/components/ui/card';

export const metadata: Metadata = { title: 'Sign in' };

// Reads the session, so it can never be prerendered.
export const dynamic = 'force-dynamic';

/**
 * The only page a signed-out visitor can reach. Everything else redirects here,
 * via `loginUrl` in `src/proxy.ts`.
 *
 * The path is not arbitrary: `/auth/sign-in` is in Neon Auth's
 * `DEFAULT_AUTH_SKIP_ROUTES`, so the gate lets it through instead of producing
 * the circular "redirect to the login page because you are not signed in".
 * Moving it means changing `loginUrl` too.
 *
 * It sits outside the `(app)` route group on purpose, so it renders against the
 * root layout with no header, no sidebar and no bottom nav. It is also the one
 * page that does not use `PageShell`: a centred auth screen is not a data view
 * with a heading above a Suspense boundary, and it has no shared container to
 * line up with. Signing in lands on `/`, not on `/profile` — a gated app's home
 * is the standings.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (await getCurrentUser()) redirect('/');

  // A returning member whose session simply expired is sent straight back
  // through Google rather than asked to click. See `shouldAutoSignIn`.
  const [jar, params, requestHeaders] = await Promise.all([
    cookies(),
    searchParams,
    headers(),
  ]);
  const errorCode = typeof params.error === 'string' ? params.error : undefined;
  const autoStart = shouldAutoSignIn({
    hasReturningFlag: jar.has(RETURNING_MEMBER_COOKIE),
    hasAuthError: params.error !== undefined,
  });
  const errorMessage = signInErrorMessage(errorCode);
  const embedded = isEmbeddedBrowser(requestHeaders.get('user-agent'));

  return (
    <main className='flex flex-1 items-center justify-center px-4 py-12'>
      <div className='w-full max-w-sm space-y-8'>
        <div className='flex flex-col items-center gap-3 text-center'>
          <img className='h-14 w-auto' src='/better-draft.png' alt='' />
          <h1 className='text-2xl font-bold tracking-tight text-white'>
            Better Draft
          </h1>
          <p className='text-sm text-white/50'>
            A better points system for one league.
          </p>
        </div>

        <Card className='border-white/10 bg-surface'>
          <CardContent className='space-y-5 pt-4 md:pt-6'>
            <p className='text-center text-sm text-white/60'>
              Sign in with the Google account that is on the league list.
            </p>

            {errorMessage && (
              <p
                role='alert'
                className='rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-white/80'
              >
                {errorMessage}
              </p>
            )}

            {embedded && (
              <p className='rounded-md border border-white/15 bg-white/5 px-3 py-2 text-sm text-white/70'>
                You opened this inside another app. Google sign-in often fails
                here. Open betterdraft.vercel.app in Chrome or Safari instead.
              </p>
            )}

            <AuthPanel
              signedIn={false}
              callbackURL='/'
              autoStart={autoStart && !embedded}
              className='w-full'
            />

            <p className='text-center text-xs text-muted-foreground'>
              Signed in and still seeing this page. Your email address is not
              linked to a manager yet. Ask the league admin to add you.
            </p>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
