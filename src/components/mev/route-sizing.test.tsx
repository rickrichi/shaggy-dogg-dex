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

  it("charges the flash-loan premium on the size (USDC/WETH case study)", () => {
    render(<RouteSizingCard />);
    const set = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    set("A reserve X", "1000");
    set("A reserve Y", "2000000");
    set("B reserve X", "1000");
    set("B reserve Y", "2040000");
    set("Gas", "12");
    set("Other", "0");
    set("Minimum net profit", "0");
    set("Maximum input", "500000");
    set("Flash-loan premium %", "0.05");
    expect(Number(stat("Optimal input q*"))).toBeCloseTo(6699.12, 1);
    expect(Number(stat("Financing λq"))).toBeCloseTo(3.34956, 4);
    expect(Number(stat("Net profit Π_net"))).toBeCloseTo(32.6988, 3);
    expect(Number(stat("Profit ceiling Π_max"))).toBeCloseTo(32.6988, 3);
    expect(stat("Decision")).toBe("send");
    set("Flash-loan premium %", "-1");
    expect(screen.getByText("Costs must be zero or more.")).toBeTruthy();
  });
});
