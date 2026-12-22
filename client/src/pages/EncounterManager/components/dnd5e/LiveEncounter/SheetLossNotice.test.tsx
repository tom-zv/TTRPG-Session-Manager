import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { PHONE_LOSS_TIMEOUT, SheetLossNotice, useSheetLoss } from "./SheetLossNotice.js";

const seren = { instanceId: 1, templateId: 101, name: "Seren Vale", displayName: "Seren" } as DnD5eEntity;

type Props = { scope: string; openable: DnD5eEntity[]; open?: DnD5eEntity; timeout?: number };
const holding: Props = { scope: "1:1:1", openable: [seren], open: seren, timeout: PHONE_LOSS_TIMEOUT };

function watch(initialProps: Props = holding) {
  return renderHook((props: Props) => useSheetLoss({ admitted: true, ...props }), { initialProps });
}
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("the notice for a lost My Sheet", () => {
  test("names the PC by its public board name and ends when the same PC is granted again, timer pending", () => {
    const { result, rerender } = watch();
    rerender({ ...holding, openable: [], open: undefined });
    expect(result.current.loss?.name).toBe("Seren");
    advance(3000);
    rerender({ ...holding, open: undefined });
    expect(result.current.loss).toBeUndefined();
  });

  test("a refused watch keeps the notice while the board still offers the PC, then a later re-grant ends it", () => {
    const { result, rerender } = watch();
    act(() => result.current.refused(1));
    rerender({ ...holding, open: undefined });
    expect(result.current.loss?.name).toBe("Seren");
    rerender({ ...holding, openable: [], open: undefined });
    expect(result.current.loss?.name).toBe("Seren");
    rerender({ ...holding, open: undefined });
    expect(result.current.loss).toBeUndefined();
  });

  test("an earlier loss's timer does not clear a newer notice with the same words", () => {
    const { result, rerender } = watch();
    act(() => result.current.refused(1));
    rerender({ ...holding, open: undefined });
    advance(5000);
    rerender(holding);
    act(() => result.current.refused(1));
    advance(PHONE_LOSS_TIMEOUT - 1);
    expect(result.current.loss?.name).toBe("Seren");
    advance(1);
    expect(result.current.loss).toBeUndefined();
  });

  test("stays without a timeout until dismissed, and a new account, campaign or run forgets it", () => {
    const desktop: Props = { ...holding, timeout: undefined };
    const { result, rerender } = watch(desktop);
    rerender({ ...desktop, openable: [], open: undefined });
    advance(60_000);
    expect(result.current.loss).toBeDefined();
    act(() => result.current.dismiss());
    expect(result.current.loss).toBeUndefined();
    rerender(desktop);
    rerender({ ...desktop, openable: [], open: undefined });
    rerender({ ...desktop, scope: "2:1:1", openable: [], open: undefined });
    expect(result.current.loss).toBeUndefined();
  });

  test("says only that My Sheet closed when no name is known", () => {
    render(<SheetLossNotice loss={{}} onDismiss={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("My Sheet closed because you no longer have access.");
    expect(screen.getByRole("button", { name: "Dismiss notice" })).toBeInTheDocument();
  });
});
