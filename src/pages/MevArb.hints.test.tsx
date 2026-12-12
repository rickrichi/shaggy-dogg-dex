import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { HintLanding, type HintLandingSummary, hintShapeLabel, isAfterLanding } from "./MevArb";

const summary: HintLandingSummary = {
  since: "2026-12-12T04:00:00.000Z",
  windowBlocks: 25,
  minSamples: 200,
  lowRate: 0.05,
  tracked: 120,
  dropped: 0,
  blocksRead: 300,
  blockReadErrors: 0,
  totals: { seen: 5000, landed: 900, notLanded: 3980, sent: 40, sentLanded: 9 },
  byShape: [
    {
      shape: "1tx:TSL",
      seen: 3000,
      landed: 850,
      notLanded: 2100,
      sent: 30,
      sentLanded: 9,
      rate: 850 / 2950,
    },
    {
      shape: "none:L",
      seen: 1900,
      landed: 30,
      notLanded: 1850,
      sent: 10,
      sentLanded: 0,
      rate: 30 / 1880,
    },
  ],
  byTarget: [
    {
      target: "hidden",
      seen: 1900,
      landed: 30,
      notLanded: 1850,
      sent: 10,
      sentLanded: 0,
      rate: 30 / 1880,
    },
    {
      target: "0x66a9893cc07d91d95644aedd05d03f95e1dba8af",
      seen: 2000,
      landed: 700,
      notLanded: 1250,
      sent: 20,
      sentLanded: 7,
      rate: 700 / 1950,
    },
  ],
  rankedSkips: 17,
};

describe("hint landing panel", () => {
  it("labels hint kinds in words", () => {
    expect(hintShapeLabel("1tx:TSL")).toBe("1 tx · reveals to, selector, logs");
    expect(hintShapeLabel("none:-")).toBe("no tx · reveals nothing");
    expect(hintShapeLabel("bundle:H")).toBe("bundle · reveals tx hash");
  });

  it("shows landing rates per kind and how often ranking used the reserved slot", () => {
    render(<HintLanding h={summary} />);
    expect(screen.getByText(/Which hints land:/)).toBeTruthy();
    expect(screen.getByText("1 tx · reveals to, selector, logs")).toBeTruthy();
    expect(screen.getByText("28.8%")).toBeTruthy();
    expect(screen.getByText("1.6%").className).toContain("text-amber-600");
    expect(screen.getByText("calls 0x66a9…a8af")).toBeTruthy();
    expect(screen.queryByText(/calls hidden/)).toBeNull();
    expect(screen.getByText(/went to likelier kinds 17 times/)).toBeTruthy();
  });

  it("renders nothing before any hint is tracked", () => {
    const { container } = render(
      <HintLanding h={{ ...summary, totals: { ...summary.totals, seen: 0 } }} />
    );
    expect(container.innerHTML).toBe("");
    expect(render(<HintLanding h={undefined} />).container.innerHTML).toBe("");
  });

  it("treats pool-only rows as after-landing", () => {
    expect(
      isAfterLanding({
        poolOnly: {
          tx: "0x1",
          blindAmountIn: 0,
          blindProfitQuote: 0,
          blindNetEth: 0,
          blindDecision: "send",
        },
      })
    ).toBe(true);
    expect(isAfterLanding({})).toBe(false);
  });
});
