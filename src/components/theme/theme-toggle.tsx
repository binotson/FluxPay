"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isThemePreference, type ThemePreference } from "@/lib/theme/theme";
import { useTheme } from "./theme-provider";

export const THEME_LABELS: Record<ThemePreference, string> = {
  system: "Match my device",
  light: "Light",
  dark: "Dark",
};

/**
 * Theme picker. The trigger icon is switched with CSS (`dark:` variant), so
 * the server and client render identical markup.
 */
export function ThemeToggle({ onChange }: { onChange?: (theme: ThemePreference) => void }) {
  const { theme, setTheme } = useTheme();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Change theme" data-testid="theme-toggle">
          <Sun className="dark:hidden" aria-hidden />
          <Moon className="hidden dark:block" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(v) => {
            if (!isThemePreference(v)) return;
            setTheme(v);
            onChange?.(v);
          }}
        >
          <DropdownMenuRadioItem value="light">
            <Sun aria-hidden /> {THEME_LABELS.light}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <Moon aria-hidden /> {THEME_LABELS.dark}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <Monitor aria-hidden /> {THEME_LABELS.system}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
