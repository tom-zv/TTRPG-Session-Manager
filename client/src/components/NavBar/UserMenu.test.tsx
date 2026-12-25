import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, test } from "vitest";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import UserMenu from "./UserMenu.js";

async function openMenu(isGm = true) {
  const user = userEvent.setup();
  renderWithProviders(
    <>
      <UserMenu />
      <button type="button">Elsewhere</button>
    </>,
    { user: testUser({ username: "gm", isGm }) },
  );
  const trigger = await screen.findByRole("button", { name: /gm/ });
  await user.click(trigger);
  return { user, trigger };
}

describe("UserMenu", () => {
  test("a press outside the menu closes it", async () => {
    const { user, trigger } = await openMenu();
    expect(screen.getByRole("button", { name: "Logout" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Elsewhere" }));

    expect(screen.queryByRole("button", { name: "Logout" })).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  test("a press inside the menu keeps it open", async () => {
    const { user } = await openMenu();

    await user.click(screen.getByText("Dungeon Master"));

    expect(screen.getByRole("button", { name: "Logout" })).toBeInTheDocument();
  });

  test("a press on the trigger closes the open menu and does not reopen it", async () => {
    const { user, trigger } = await openMenu();

    await user.click(trigger);

    expect(screen.queryByRole("button", { name: "Logout" })).not.toBeInTheDocument();
  });

  test("Escape closes the menu and returns focus to the trigger", async () => {
    const { user, trigger } = await openMenu();
    screen.getByRole("button", { name: "Logout" }).focus();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("button", { name: "Logout" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  test("Escape with focus elsewhere closes the menu and leaves focus alone", async () => {
    const { user } = await openMenu();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("button", { name: "Logout" })).not.toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });

  test("a GM opens the AI settings from it, and closing them returns focus to the trigger", async () => {
    server.use(
      http.get("/api/users/me/preferences", () => json({ preferences: {} })),
      http.get("/api/ai/lock", () => json({ step: "off", knownDevice: false, unlockedUntil: null, closedUntil: null })),
    );
    const { user, trigger } = await openMenu();
    await user.click(screen.getByRole("button", { name: "AI" }));
    expect(await screen.findByRole("dialog", { name: "AI" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  test("a player's menu has no AI", async () => {
    await openMenu(false);
    expect(screen.getByRole("button", { name: "Logout" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "AI" })).not.toBeInTheDocument();
  });
});
