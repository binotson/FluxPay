import { expect, test, type Page } from "@playwright/test";

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("landing page", () => {
  test("presents FluxPay and routes to sign-up and sign-in", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("FluxPay");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Just Ask. We Handle the Rest.");
    await expect(page.getByRole("link", { name: "Create a free account" })).toHaveAttribute("href", "/register");
    await expect(page.getByRole("main").getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    for (const service of ["Data", "Airtime", "Cable TV", "Electricity"]) {
      await expect(page.getByRole("heading", { name: service, exact: true })).toBeVisible();
    }
  });

  test("sends security headers", async ({ request }) => {
    const res = await request.get("/");
    expect(res.headers()["x-content-type-options"]).toBe("nosniff");
    expect(res.headers()["x-frame-options"]).toBe("DENY");
    expect(res.headers()["x-powered-by"]).toBeUndefined();
  });
});

test.describe("responsive layout", () => {
  for (const path of ["/", "/login", "/register", "/forgot-password"]) {
    test(`${path} fits a small phone screen`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await page.goto(path);
      await expectNoHorizontalScroll(page);
    });
  }
});

test.describe("theme", () => {
  test("follows the device setting by default", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  });

  test("an explicit choice applies immediately and survives a reload without flashing", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    await page.getByTestId("theme-toggle").click();
    await page.getByRole("menuitemradio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    // Record the class at the very first script that runs after <head>.
    await page.addInitScript(() => {
      document.addEventListener(
        "readystatechange",
        () => {
          (window as unknown as { __firstClass: string }).__firstClass ??= document.documentElement.className;
        },
        { once: true },
      );
    });
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    const firstClass = await page.evaluate(() => (window as unknown as { __firstClass?: string }).__firstClass);
    expect(firstClass).toMatch(/\bdark\b/);

    // The dark palette is really in use.
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).toBe("rgb(10, 15, 30)");
  });
});

test.describe("route protection", () => {
  for (const path of ["/overview", "/wallet", "/account", "/buy/data", "/orders", "/assistant"]) {
    test(`${path} requires sign-in`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(`/login?next=${encodeURIComponent(path)}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    });
  }

  test("a forged session cookie never reveals account data", async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: "fluxpay_session", value: "forged", url: baseURL! }]);
    const res = await page.request.get("/api/v1/me");
    expect([401, 503]).toContain(res.status());
    await page.goto("/overview");
    await expect(page.getByTestId("wallet-balance")).toHaveCount(0);
  });
});

test.describe("auth screens", () => {
  test("sign-in form is labelled and links to the other auth screens", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByRole("link", { name: /create an account|sign up|register/i })).toHaveAttribute(
      "href",
      /\/register/,
    );
    await expect(page.getByRole("link", { name: /forgot/i })).toHaveAttribute("href", /\/forgot-password/);
  });
});
