// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_STORAGE_KEY, themeInitScript } from "@/lib/theme/theme";
import { ThemeProvider, useTheme } from "./theme-provider";

let systemDark = false;
const listeners = new Set<(e: MediaQueryListEvent) => void>();

function installMatchMedia() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("dark") ? systemDark : false,
    media: query,
    addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
  }));
}

function setSystemDark(value: boolean) {
  systemDark = value;
  for (const fn of listeners) fn({ matches: value } as MediaQueryListEvent);
}

function Probe() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="resolved">{resolvedTheme}</span>
      <button onClick={() => setTheme("dark")}>dark</button>
      <button onClick={() => setTheme("light")}>light</button>
      <button onClick={() => setTheme("system")}>system</button>
    </div>
  );
}

const html = () => document.documentElement;

beforeEach(() => {
  systemDark = false;
  listeners.clear();
  installMatchMedia();
  window.localStorage.clear();
  html().className = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ThemeProvider", () => {
  it("defaults to the device setting", () => {
    systemDark = true;
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId("theme")).toHaveTextContent("system");
    expect(screen.getByTestId("resolved")).toHaveTextContent("dark");
    expect(html()).toHaveClass("dark");
  });

  it("applies and remembers an explicit choice", () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    act(() => screen.getByText("dark").click());
    expect(html()).toHaveClass("dark");
    expect(html().style.colorScheme).toBe("dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");

    act(() => screen.getByText("light").click());
    expect(html()).not.toHaveClass("dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("follows device changes only in system mode", () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    act(() => setSystemDark(true));
    expect(html()).toHaveClass("dark");

    act(() => screen.getByText("light").click());
    act(() => setSystemDark(true));
    expect(html()).not.toHaveClass("dark");
  });

  it("ignores invalid stored values", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "neon");
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId("theme")).toHaveTextContent("system");
  });

  it("still works when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    act(() => screen.getByText("dark").click());
    expect(html()).toHaveClass("dark");
    vi.restoreAllMocks();
  });
});

describe("pre-paint theme script", () => {
  const run = () => new Function(themeInitScript)();

  it("applies a stored dark preference before React loads", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
    run();
    expect(html()).toHaveClass("dark");
    expect(html().dataset.themePreference).toBe("dark");
  });

  it("falls back to the device setting", () => {
    systemDark = true;
    run();
    expect(html()).toHaveClass("dark");
    expect(html().dataset.themePreference).toBe("system");
  });

  it("never throws, even without matchMedia", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(run).not.toThrow();
  });
});
