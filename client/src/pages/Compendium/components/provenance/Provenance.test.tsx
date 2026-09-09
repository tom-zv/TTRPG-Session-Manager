import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "src/test/render.js";
import { DeleteRecordDialog, DependantsError } from "./DeleteRecordDialog.js";
import { DuplicateDialog } from "./DuplicateDialog.js";
import { OriginBadge, originOf } from "./OriginBadge.js";
import { OriginFilter } from "./OriginFilter.js";
import { ResetDialog } from "./ResetDialog.js";

const current = { name: "Fireball", level: 3, details: { properties: ["Light", "Finesse"] } };
const official = { name: "Fireball", level: 4, details: { properties: ["Light", "Versatile", "Finesse"] } };

const renderReset = (overrides: Partial<React.ComponentProps<typeof ResetDialog>> = {}) => {
  const props = {
    name: "Fireball",
    noun: "spell",
    current,
    officialKey: ["official", "spell", 1],
    loadOfficial: vi.fn(async () => official),
    reset: vi.fn(async () => ({ ok: true })),
    onClose: vi.fn(),
    onReset: vi.fn(),
    ...overrides,
  };
  renderWithProviders(<ResetDialog {...props} />);
  return props;
};

describe("ResetDialog", () => {
  test("lists only the changed fields, nested lists included, and resets once", async () => {
    const user = userEvent.setup();
    const props = renderReset();
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(table).getByRole("rowheader", { name: "Level" })).toBeVisible();
    expect(within(table).getByRole("rowheader", { name: "Details › Properties" })).toBeVisible();
    expect(within(table).queryByRole("rowheader", { name: "Name" })).not.toBeInTheDocument();
    expect(rows[1]).toHaveTextContent("Versatile");

    const confirm = screen.getByRole("button", { name: "Reset to official" });
    await user.dblClick(confirm);
    await waitFor(() => expect(props.onReset).toHaveBeenCalledTimes(1));
    expect(props.reset).toHaveBeenCalledTimes(1);
  });

  test("a failed reset keeps the dialog open with the error", async () => {
    const user = userEvent.setup();
    const props = renderReset({ reset: vi.fn(async () => { throw new Error("This spell has no official version."); }) });
    await user.click(await screen.findByRole("button", { name: "Reset to official" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This spell has no official version.");
    expect(props.onReset).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Reset Fireball to official?" })).toBeVisible();
    // The action can be retried.
    expect(screen.getByRole("button", { name: "Reset to official" })).toBeEnabled();
  });

  test("an unreadable official version blocks the reset and says why", async () => {
    renderReset({ loadOfficial: vi.fn(async () => { throw new Error("This item has no official version."); }) });
    expect(await screen.findByRole("alert")).toHaveTextContent("no official version");
    expect(screen.getByRole("button", { name: "Reset to official" })).toBeDisabled();
  });

  test("an identical official version says nothing differs", async () => {
    renderReset({ loadOfficial: vi.fn(async () => current) });
    expect(await screen.findByText(/Nothing differs from the official version/)).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset to official" })).toBeEnabled();
  });
});

describe("DuplicateDialog", () => {
  test("sends only what the GM typed, so the server picks the other defaults", async () => {
    const user = userEvent.setup();
    const duplicate = vi.fn(async () => ({ id: 9 }));
    const onDuplicated = vi.fn();
    renderWithProviders(<DuplicateDialog name="Fireball" noun="spell" duplicate={duplicate} onClose={vi.fn()} onDuplicated={onDuplicated} />);
    await user.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(onDuplicated).toHaveBeenCalledWith({ id: 9 }));
    expect(duplicate).toHaveBeenCalledWith({});
  });

  test("a refused copy shows the error and stays open", async () => {
    const user = userEvent.setup();
    const duplicate = vi.fn(async () => { throw new Error("A spell with this name already exists."); });
    renderWithProviders(<DuplicateDialog name="Fireball" noun="spell" duplicate={duplicate} onClose={vi.fn()} onDuplicated={vi.fn()} />);
    await user.type(screen.getByRole("textbox", { name: "Name of the copy" }), " Mine ");
    await user.type(screen.getByRole("textbox", { name: "Source" }), "table");
    await user.click(screen.getByRole("button", { name: "Duplicate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
    expect(duplicate).toHaveBeenCalledWith({ name: "Mine", source: "table" });
  });
});

describe("DeleteRecordDialog", () => {
  test("a refusal because of dependants asks for the cascade, with the count", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async (options: { cascade: boolean }) => { if (!options.cascade) throw new DependantsError(1); });
    const onDeleted = vi.fn();
    renderWithProviders(<DeleteRecordDialog name="Fighter" noun="option" remove={remove} onClose={vi.fn()} onDeleted={onDeleted} />);
    await user.click(screen.getByRole("button", { name: "Delete option" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("1 other option belongs to Fighter and is deleted with it.");
    expect(onDeleted).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete all 2" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(remove.mock.calls.map(([options]) => options)).toEqual([{ cascade: false }, { cascade: true, expected: 1 }]);
  });

  test("known dependants are named on the first screen and one click deletes them with it", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async () => {});
    const onDeleted = vi.fn();
    renderWithProviders(<DeleteRecordDialog name="Fighter" noun="option" knownDependants={{ count: 3 }} remove={remove} onClose={vi.fn()} onDeleted={onDeleted} />);
    expect(screen.getByRole("alert")).toHaveTextContent("3 other options belong to Fighter and are deleted with it.");
    await user.click(screen.getByRole("button", { name: "Delete all 4" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(remove.mock.calls).toEqual([[{ cascade: true, expected: 3 }]]);
  });

  test("a cascade refused because the count changed shows the server's count, and the second click sends that count", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async (options: { cascade: boolean; expected?: number }) => {
      if (options.expected !== 5) throw new DependantsError(5);
    });
    const onDeleted = vi.fn();
    renderWithProviders(<DeleteRecordDialog name="Fighter" noun="option" knownDependants={{ count: 3 }} remove={remove} onClose={vi.fn()} onDeleted={onDeleted} />);
    await user.click(screen.getByRole("button", { name: "Delete all 4" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("5 other options belong to Fighter and are deleted with it.");
    expect(onDeleted).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete all 6" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(remove.mock.calls).toEqual([[{ cascade: true, expected: 3 }], [{ cascade: true, expected: 5 }]]);
  });

  test("a cascade refused because nothing belongs to the record any more becomes an ordinary delete", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async (options: { cascade: boolean; expected?: number }) => {
      if (options.cascade) throw new DependantsError(0);
    });
    const onDeleted = vi.fn();
    renderWithProviders(<DeleteRecordDialog name="Fighter" noun="option" knownDependants={{ count: 1 }} remove={remove} onClose={vi.fn()} onDeleted={onDeleted} />);
    await user.click(screen.getByRole("button", { name: "Delete all 2" }));
    await user.click(await screen.findByRole("button", { name: "Delete option" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(remove.mock.calls).toEqual([[{ cascade: true, expected: 1 }], [{ cascade: false }]]);
  });

  test("dependants that may sit deeper say at least, and without any the first screen stays as before", async () => {
    renderWithProviders(<DeleteRecordDialog name="Fighter" noun="option" knownDependants={{ count: 2, atLeast: true }} remove={vi.fn()} onClose={vi.fn()} onDeleted={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("At least 2 other options belong to Fighter and are deleted with it.");
    expect(screen.getByRole("button", { name: "Delete all" })).toBeEnabled();
  });

  test("no known dependants: the first screen has no note and the refusal still asks", async () => {
    renderWithProviders(<DeleteRecordDialog name="Fighter" noun="option" knownDependants={{ count: 0 }} remove={vi.fn()} onClose={vi.fn()} onDeleted={vi.fn()} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete option" })).toBeEnabled();
  });

  test("another failure shows its message and leaves the dialog open", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(async () => { throw new Error("The entity is in an encounter."); });
    renderWithProviders(<DeleteRecordDialog name="Owlbear" noun="entity" remove={remove} onClose={vi.fn()} onDeleted={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Delete entity" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("in an encounter");
    expect(screen.getByRole("dialog", { name: "Delete Owlbear?" })).toBeVisible();
  });
});

describe("origin parts", () => {
  test("the badge names the origin, and an entity's flags map to it", () => {
    expect(originOf({ imported: true, locallyEdited: false })).toBe("imported");
    expect(originOf({ imported: true, locallyEdited: true })).toBe("edited");
    expect(originOf({ imported: false, locallyEdited: false })).toBe("homebrew");
    renderWithProviders(<><OriginBadge origin="imported" /><OriginBadge origin="edited" /><OriginBadge origin="homebrew" /></>);
    expect(screen.getAllByText(/^(Official|Edited|Homebrew)$/).map(node => node.textContent)).toEqual(["Official", "Edited", "Homebrew"]);
  });

  test("the filter always offers every origin, and the sources it is given", async () => {
    const user = userEvent.setup();
    const onOrigin = vi.fn();
    const onSource = vi.fn();
    renderWithProviders(
      <OriginFilter origin="edited" onOriginChange={onOrigin} source="" onSourceChange={onSource} sources={["MM", "PHB"]} />,
    );
    const origin = screen.getByRole("combobox", { name: "Origin" });
    expect(within(origin).getAllByRole("option").map(option => option.textContent)).toEqual(["Any origin", "Official", "Edited", "Homebrew"]);
    await user.selectOptions(origin, "homebrew");
    expect(onOrigin).toHaveBeenCalledWith("homebrew");
    await user.selectOptions(screen.getByRole("combobox", { name: "Source" }), "PHB");
    expect(onSource).toHaveBeenCalledWith("PHB");
  });
});
