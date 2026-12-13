import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RouteSizingCard } from "./RouteSizing";

const stat = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

describe("RouteSizingCard", () => {
  it("opens on the worked example", () => {
    render(<RouteSizingCard />);
    expect(stat("Spot spread (B over A)")).toBe("15.000%");
    expect(stat("Optimal input q*")).toBe("6.94757");
    expect(stat("Route output Y(q)")).toBe("7.42809");
    expect(stat("Gross profit")).toBe("0.48052");
    expect(stat("Net profit Π_net")).toBe("0.23052");
    expect(stat("Decision")).toBe("send");
    expect(screen.getByText(/within one grid step/)).toBeTruthy();
  });

  it("applies the gates and caps the size", () => {
    render(<RouteSizingCard />);
    fireEvent.change(screen.getByLabelText("Minimum net profit"), { target: { value: "0.3" } });
    expect(stat("Decision")).toBe("skip");
    expect(screen.getByText("net profit below the minimum.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Maximum input"), { target: { value: "2" } });
    expect(stat("Size (capped)")).toBe("2.00000");
  });

  it("skips when the gap does not beat the fees, and reports bad input", () => {
    render(<RouteSizingCard />);
    fireEvent.change(screen.getByLabelText("A reserve Y"), { target: { value: "230" } });
    expect(stat("Optimal input q*")).toBe("0.00000");
    expect(screen.getByText("no profitable size: spread below the break-even.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("B fee %"), { target: { value: "100" } });
    expect(screen.getByText("Fees must be at least 0% and below 100%.")).toBeTruthy();
  });
});
