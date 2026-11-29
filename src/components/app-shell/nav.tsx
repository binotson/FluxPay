"use client";

import { LayoutDashboard, MessageCircle, Receipt, ShoppingBag, UserRound, Wallet, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

/** Account is reached from the avatar menu on phones (five tabs fit). */
export const NAV_ITEMS: readonly (NavItem & { match?: string; mobile?: boolean })[] = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, mobile: true },
  { href: "/buy/data", label: "Buy", icon: ShoppingBag, match: "/buy", mobile: true },
  { href: "/assistant", label: "Assistant", icon: MessageCircle, mobile: true },
  { href: "/orders", label: "Orders", icon: Receipt, mobile: true },
  { href: "/wallet", label: "Wallet", icon: Wallet, mobile: true },
  { href: "/account", label: "Account", icon: UserRound, mobile: false },
];

export function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Reads the URL, so it must render inside <Suspense> (dynamic routes). */
export function SidebarNav() {
  return <SidebarNavList pathname={usePathname()} />;
}

/** Pure list: also the Suspense fallback (no active item). */
export function SidebarNavList({ pathname }: { pathname: string }) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-1">
      {NAV_ITEMS.map(({ href, label, icon: Icon, match }) => {
        const active = isActivePath(pathname, match ?? href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
              active ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <Icon className="size-4.5" aria-hidden />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

export function BottomNav({ className }: { className?: string }) {
  return <BottomNavList pathname={usePathname()} className={className} />;
}

export function BottomNavList({ pathname, className }: { pathname: string; className?: string }) {
  return (
    <nav
      aria-label="Main"
      className={cn(
        "fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur",
        className,
      )}
    >
      <ul className="mx-auto grid max-w-md grid-cols-5">
        {NAV_ITEMS.filter((i) => i.mobile).map(({ href, label, icon: Icon, match }) => {
          const active = isActivePath(pathname, match ?? href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium",
                  active ? "text-primary" : "text-muted-foreground",
                )}
              >
                <Icon className="size-5" aria-hidden />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
