import { fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog.js";

const renderDialog = (overrides: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <ConfirmDialog
      isOpen
      title="Delete encounter?"
      message="This cannot be undone."
      confirmLabel="Delete"
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...overrides}
    />,
  );
  return { onConfirm, onCancel };
};

describe("ConfirmDialog", () => {
  test("shows the question and starts on Cancel, so a repeated Enter never confirms", async () => {
    const user = userEvent.setup();
    const { onConfirm, onCancel } = renderDialog();

    expect(screen.getByRole("dialog", { name: "Delete encounter?" })).toHaveTextContent("This cannot be undone.");
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());

    await user.keyboard("{Enter}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  test("the confirm button confirms once", async () => {
    const user = userEvent.setup();
    const { onConfirm, onCancel } = renderDialog();

    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  test("Escape cancels", async () => {
    const user = userEvent.setup();
    const { onConfirm, onCancel } = renderDialog();

    await user.keyboard("{Escape}");

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  test("renders nothing while closed", () => {
    renderDialog({ isOpen: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("the cancel label can be reworded", () => {
    renderDialog({ cancelLabel: "Keep editing" });
    expect(screen.getByRole("button", { name: "Keep editing" })).toBeVisible();
  });

  test("a Back side button outside cancels, as a primary press does", () => {
    const { onCancel } = renderDialog();
    fireEvent.mouseDown(screen.getByLabelText("Dialog overlay"), { button: 3 });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  test("an asker that keeps it open on history buttons is not cancelled by Back or Forward", () => {
    const { onCancel } = renderDialog({ keepOpenOnHistoryButtons: true });
    const overlay = screen.getByLabelText("Dialog overlay");
    fireEvent.mouseDown(overlay, { button: 3 });
    fireEvent.mouseDown(overlay, { button: 4 });
    expect(onCancel).not.toHaveBeenCalled();
  });
});
