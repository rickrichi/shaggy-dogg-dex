import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { requestedTier2, Tier2RequestBanner, type Tier2TelemetrySummary } from "./MevArb";

const tier2 = (over: Partial<Tier2TelemetrySummary> = {}): Tier2TelemetrySummary => ({
  enabled: true,
  authorityEnabled: false,
  eligible: true,
  samples: 50,
  agreedSamples: 47,
  agreementRate: 0.94,
  streak: 3,
  reason: null,
  totals: { evaluated: 1, unavailable: 0, authorityUsed: 0, improvedCount: 0, adaptiveExpansions: 0 },
  last: null,
  ...over,
});

const show = (search: string, t: Tier2TelemetrySummary) => {
  window.history.replaceState(null, "", `/mev${search}`);
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Tier2RequestBanner chains={[{ tier2: t }]} />
    </QueryClientProvider>
  );
};

afterEach(() => window.history.replaceState(null, "", "/"));

describe("agent-prepared Tier 2 change", () => {
  it("reads only on/off from the link", () => {
    expect(requestedTier2("?tier2=on")).toBe(true);
    expect(requestedTier2("?tier2=off")).toBe(false);
    expect(requestedTier2("?tier2=yes")).toBeNull();
    expect(requestedTier2("")).toBeNull();
  });

  it("shows nothing without a request", () => {
    const { container } = show("", tier2());
    expect(container).toBeEmptyDOMElement();
  });

  it("asks for the owner signature and changes nothing on its own", () => {
    show("?tier2=on", tier2());
    expect(screen.getByText(/turn Tier 2 execution authority ON/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing has changed yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign and turn ON" })).toBeEnabled();
  });

  it("blocks turning on during burn-in and says when nothing needs changing", () => {
    show("?tier2=on", tier2({ eligible: false }));
    expect(screen.getByRole("button", { name: "Sign and turn ON" })).toBeDisabled();
    expect(screen.getByText(/still in burn-in/)).toBeInTheDocument();
  });

  it("reports an already-applied state and dismisses the request from the URL", () => {
    show("?tier2=off", tier2({ authorityEnabled: false }));
    expect(screen.getByText(/already OFF/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sign and turn/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(window.location.search).toBe("");
    expect(screen.queryByText(/Change prepared/)).toBeNull();
  });
});
