import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test } from "vitest";
import { apiError } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import UserMenu from "./UserMenu.js";

async function openForm() {
  const user = userEvent.setup();
  renderWithProviders(<UserMenu />, { user: testUser({ username: "gm" }) });
  await user.click(await screen.findByRole("button", { name: /gm/ }));
  await user.click(screen.getByRole("button", { name: "Change password" }));
  const fill = async (current: string, next: string, repeat: string) => {
    for (const [label, value] of [["Current password", current], ["New password", next], ["Repeat new password", repeat]]) {
      await user.clear(screen.getByLabelText(label));
      await user.type(screen.getByLabelText(label), value);
    }
    await user.click(screen.getByRole("button", { name: "Change password" }));
  };
  return { user, fill };
}

test("a mismatch is not sent, a refusal is shown, and a success closes back to the menu button", async () => {
  const bodies: unknown[] = [];
  server.use(http.put("/api/auth/password", async ({ request }) => {
    const body = await request.json() as { currentPassword: string };
    bodies.push(body);
    return body.currentPassword === "old" ? new Response(null, { status: 204 }) : apiError(400, "Current password is incorrect");
  }));
  const { user, fill } = await openForm();

  await fill("wrong", "fresh", "frash");
  expect(screen.getByLabelText("Repeat new password")).toHaveAccessibleDescription("Passwords do not match");
  expect(bodies).toEqual([]);

  await fill("wrong", "fresh", "fresh");
  expect(await screen.findByRole("alert")).toHaveTextContent("Current password is incorrect");

  await fill("old", "fresh", "fresh");
  expect(await screen.findByRole("status")).toHaveTextContent(/other devices are signed out/);
  expect(bodies.at(-1)).toEqual({ currentPassword: "old", newPassword: "fresh" });

  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(screen.getByRole("button", { name: /gm/ })).toHaveFocus());
});
