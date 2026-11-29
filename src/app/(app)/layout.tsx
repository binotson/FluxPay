import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { BottomNav, BottomNavList, SidebarNav, SidebarNavList } from "@/components/app-shell/nav";
import { AccountThemeToggle, UserMenu } from "@/components/app-shell/user-menu";
import { Logo, Skeleton } from "@/components/ui/misc";
import { getCurrentProfileOrNull } from "@/server/auth/current-user";
import { logger } from "@/server/observability/logger";

/**
 * Signed-in app shell. The frame (navigation, header) is static; only the
 * user controls stream in. Each page enforces authentication itself.
 */
export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-full flex-1">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to content
      </a>

      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-8 border-r border-border bg-card px-4 py-6 md:flex">
        <Link href="/overview" className="px-2">
          <Logo />
        </Link>
        <Suspense fallback={<SidebarNavList pathname="" />}>
          <SidebarNav />
        </Suspense>
        <p className="mt-auto px-3 text-xs text-muted-foreground">Just Ask. We Handle the Rest.</p>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-border bg-background/85 px-4 backdrop-blur md:px-8">
          <Link href="/overview" className="md:hidden">
            <Logo />
          </Link>
          <div className="ml-auto flex items-center gap-2">
            <Suspense fallback={<Skeleton className="size-10 rounded-full" />}>
              <ShellUserControls />
            </Suspense>
          </div>
        </header>
        <main id="main" className="flex flex-1 flex-col pb-24 md:pb-0">
          {children}
        </main>
      </div>

      <Suspense fallback={<BottomNavList pathname="" className="md:hidden" />}>
        <BottomNav className="md:hidden" />
      </Suspense>
    </div>
  );
}

async function ShellUserControls() {
  let profile;
  try {
    profile = await getCurrentProfileOrNull();
  } catch (err) {
    // Let Next.js handle its own control-flow errors (e.g. the signal that
    // this part renders at request time) instead of swallowing them.
    unstable_rethrow(err);
    // The page shows the error; the header just omits the user controls.
    logger.warn("app shell could not load the user", { error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
  if (!profile) return null;
  return (
    <>
      <AccountThemeToggle savedTheme={profile.preferences.theme} />
      <UserMenu user={{ displayName: profile.displayName, email: profile.email }} />
    </>
  );
}
