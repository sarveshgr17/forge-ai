import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { percentOf } from "../src/features/billing/percent.ts";
import { renderApp } from "./render.tsx";
import { FakeServer, failure } from "./server.ts";

it("shows the plan and today's usage, and no way to pay when payments are off", async () => {
  renderApp(new FakeServer(), "/billing");
  await screen.findByText("Free");
  const bar = screen.getByRole("progressbar", { name: "AI used today" });
  expect(bar.getAttribute("aria-valuenow")).toBe("25");
  expect(bar.getAttribute("aria-valuemax")).toBe("100");
  expect(screen.getByText("25% of the daily limit")).toBeDefined();
  expect(screen.getByText(/Payments are switched off/)).toBeDefined();
  expect(screen.queryByRole("button", { name: /Upgrade|Manage/ })).toBeNull();
});

it("offers an upgrade when payments are on, and shows why it failed", async () => {
  const server = new FakeServer();
  server.billing.isEnabled = true;
  server.on.set("POST /api/billing/checkout", () => failure("ALREADY_SUBSCRIBED", "You have a subscription"));
  const { user } = renderApp(server, "/billing");
  await user.click(await screen.findByRole("button", { name: "Upgrade to Pro" }));
  await screen.findByText("You have a subscription");
});

it("shows when a cancelled plan ends, and links to Stripe's portal", async () => {
  const server = new FakeServer();
  server.billing = {
    isEnabled: true,
    subscription: {
      plan: "PRO", status: "ACTIVE", currentPeriodEnd: "2027-01-15T00:00:00.000Z", cancelAtPeriodEnd: true,
    },
    usage: { usedTokens: 12_000_000, limitTokens: 10_000_000 },
  };
  renderApp(server, "/billing");
  await screen.findByRole("button", { name: "Manage subscription" });
  expect(screen.getByText(/Ends on/)).toBeDefined();
  // More than the limit is possible, but not more than a full bar.
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
});

it.each([[0, "0%"], [1, "<1%"], [9_999, "<1%"], [10_000, "1%"], [84_210, "8%"], [999_999, "99%"], [1_000_000, "100%"], [1_200_000, "120%"]])(
  "%d of a million tokens are shown as %s",
  (tokens, shown) => { expect(percentOf(tokens, 1_000_000)).toBe(shown); },
);
