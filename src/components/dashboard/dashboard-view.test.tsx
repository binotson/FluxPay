// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DashboardSummary, WalletOverview } from "@/lib/dashboard/types";
import { DashboardView } from "./dashboard-view";
import { WalletView } from "./wallet-view";

// TEST FIXTURES: shapes match what the dashboard service returns.
const emptySummary: DashboardSummary = {
  wallet: { id: "w1", currency: "NGN", status: "ACTIVE", balanceKobo: "0" },
  rewardPoints: "0",
  unreadNotifications: 0,
  recentOrders: [],
};

const verifiedUser = { displayName: "Amina Bello", emailVerified: true };

describe("DashboardView", () => {
  it("shows real empty states for a new account", () => {
    render(<DashboardView funding="not_configured" user={verifiedUser} summary={emptySummary} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Welcome back, Amina");
    expect(screen.getByTestId("wallet-balance")).toHaveTextContent("₦0.00");
    expect(screen.getByTestId("reward-points")).toHaveTextContent("0");
    expect(screen.getByText("No transactions yet")).toBeInTheDocument();
    expect(screen.queryByTestId("recent-orders")).not.toBeInTheDocument();
  });

  it("keeps wallet funding disabled until payments are available", () => {
    render(<DashboardView funding="not_configured" user={verifiedUser} summary={emptySummary} />);
    const fund = screen.getByRole("button", { name: /fund wallet/i });
    expect(fund).toBeDisabled();
    expect(fund).toHaveAccessibleDescription(/coming soon/i);
  });

  it("asks unverified users to verify their email", () => {
    render(<DashboardView funding="not_configured" user={{ displayName: null, emailVerified: false }} summary={emptySummary} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Welcome to FluxPay");
    expect(screen.getByRole("link", { name: /verify now/i })).toHaveAttribute("href", "/verify-email");
  });

  it("lists recent orders with amounts and customer-facing statuses", () => {
    const summary: DashboardSummary = {
      ...emptySummary,
      wallet: { id: "w1", currency: "NGN", status: "ACTIVE", balanceKobo: "1234567" },
      rewardPoints: "12500",
      recentOrders: [
        {
          id: "o1",
          reference: "FXP-1",
          serviceType: "AIRTIME",
          destination: "+234801****678",
          amountKobo: "100000",
          status: "SUCCESSFUL",
          createdAt: "2026-11-29T09:00:00Z",
        },
        {
          id: "o2",
          reference: "FXP-2",
          serviceType: "ELECTRICITY",
          destination: "*******5678",
          amountKobo: "500000",
          status: "RECONCILIATION_REQUIRED",
          createdAt: "2026-11-28T09:00:00Z",
        },
      ],
    };
    render(<DashboardView funding="not_configured" user={verifiedUser} summary={summary} />);
    expect(screen.getByTestId("wallet-balance")).toHaveTextContent("₦12,345.67");
    expect(screen.getByTestId("reward-points")).toHaveTextContent("12,500");

    const items = within(screen.getByTestId("recent-orders")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Airtime · +234801****678");
    expect(items[0]).toHaveTextContent("₦1,000.00");
    expect(items[0]).toHaveTextContent("Successful");
    // Internal states are not exposed to customers.
    expect(items[1]).toHaveTextContent("Processing");
    expect(items[1]).not.toHaveTextContent(/reconciliation/i);
  });

  it("explains a frozen wallet", () => {
    render(
      <DashboardView
        funding="not_configured"
        user={verifiedUser}
        summary={{ ...emptySummary, wallet: { ...emptySummary.wallet!, status: "FROZEN" } }}
      />,
    );
    expect(screen.getByText("Frozen")).toBeInTheDocument();
    expect(screen.getByText(/temporarily frozen/i)).toBeInTheDocument();
  });
});

describe("WalletView", () => {
  it("shows an empty activity state", () => {
    render(<WalletView funding="not_configured" overview={{ wallet: emptySummary.wallet, activity: [] }} />);
    expect(screen.getByText("No wallet activity yet")).toBeInTheDocument();
  });

  it("shows money in and out with running balances", () => {
    const overview: WalletOverview = {
      wallet: { id: "w1", currency: "NGN", status: "ACTIVE", balanceKobo: "150000" },
      activity: [
        {
          id: "e2",
          type: "PURCHASE_HOLD",
          description: "Airtime purchase",
          flow: "out",
          amountKobo: "50000",
          balanceAfterKobo: "150000",
          postedAt: "2026-11-29T10:00:00Z",
        },
        {
          id: "e1",
          type: "WALLET_FUNDING",
          description: "Card payment",
          flow: "in",
          amountKobo: "200000",
          balanceAfterKobo: "200000",
          postedAt: "2026-11-29T09:00:00Z",
        },
      ],
    };
    render(<WalletView funding="not_configured" overview={overview} />);
    const items = within(screen.getByTestId("wallet-activity")).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Money out: −₦500.00");
    expect(items[0]).toHaveTextContent("Balance ₦1,500.00");
    expect(items[1]).toHaveTextContent("Wallet funding");
    expect(items[1]).toHaveTextContent("Money in: +₦2,000.00");
  });
});
