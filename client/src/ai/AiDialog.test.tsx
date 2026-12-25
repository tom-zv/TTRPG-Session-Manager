import { useRef } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AiProviderDTO } from "shared/DTO/ai/chats.js";
import type { AiDeviceDTO, AiLockDTO, AiUnlockRequestDTO } from "shared/DTO/ai/types.js";
import type { UserPreferencesPatch } from "shared/domain/users/preferences.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { AiDialog } from "./AiDialog.js";

const locked: AiLockDTO = { step: "locked", knownDevice: false, unlockedUntil: null, closedUntil: null };
const unlocked: AiLockDTO = { step: null, knownDevice: true, unlockedUntil: "2999-01-01T20:00:00.000Z", closedUntil: null };
const device = (id: number, label: string, current = false): AiDeviceDTO => ({
  id, label, current, addedAt: "2026-12-01T10:00:00.000Z", lastUsedAt: "2026-12-20T10:00:00.000Z", trustedUntil: "2026-12-31T10:00:00.000Z",
});

/** The server's side: what the lock and the switch are now. Tests change them as the server would. */
let state: { enabled: boolean; lock: AiLockDTO; devices: AiDeviceDTO[]; tries: AiUnlockRequestDTO[]; agent: AiProviderDTO };
beforeEach(() => {
  state = { enabled: true, lock: locked, devices: [device(1, "Chrome on Windows", true), device(2, "Safari on iOS")], tries: [], agent: { id: "claude", name: "Claude", aliases: [], isRunning: false, problem: null, models: [], commands: [], takesPictures: true, choice: null } };
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: { ai: { enabled: state.enabled } } })),
    http.patch("/api/users/me/preferences", async ({ request }) => {
      state.enabled = (await request.json() as UserPreferencesPatch).ai!.enabled!;
      state.lock = { ...state.lock, step: state.enabled ? "locked" : "off", unlockedUntil: null };
      return json({ preferences: { ai: { enabled: state.enabled } } });
    }),
    http.get("/api/ai/lock", () => json(state.lock)),
    http.get("/api/ai/providers", () => json({ providers: [state.agent] })),
    http.get("/api/ai/devices", () => json({ devices: state.devices })),
    http.post("/api/ai/unlock", async ({ request }) => {
      state.tries.push(await request.json() as AiUnlockRequestDTO);
      state.lock = unlocked;
      return json(state.lock);
    }),
    http.post("/api/ai/lock", () => { state.lock = { ...unlocked, step: "locked", unlockedUntil: null }; return json(state.lock); }),
    http.delete("/api/ai/devices/:id", ({ params }) => {
      const [gone] = state.devices.filter(known => known.id === Number(params.id));
      state.devices = state.devices.filter(known => known !== gone);
      if (gone.current) state.lock = locked;
      return new Response(null, { status: 204 });
    }),
  );
});

const Host = () => <AiDialog userId={1} returnFocusRef={useRef(null)} onClose={vi.fn()} />;
function open() {
  renderWithProviders(<Host />, { user: testUser() });
  return userEvent.setup();
}
const aiSwitch = () => screen.findByRole("switch", { name: /Use AI/ });

describe("the AI dialog", () => {
  test("a new browser asks for the password and a code; once open it lists the devices, and locking asks for the password only", async () => {
    const user = open();
    await user.type(await screen.findByLabelText("AI password"), " a long secret ");
    await user.type(screen.getByLabelText(/Code from/), "123456");
    await user.click(screen.getByRole("button", { name: "Unlock" }));

    expect(await screen.findByText(/Unlocked until/)).toBeInTheDocument();
    expect(state.tries).toEqual([{ password: " a long secret ", code: "123456" }]);
    const items = await within(await screen.findByRole("region", { name: "Trusted devices" })).findAllByRole("listitem");
    expect(items.map(item => within(item).queryByText("This browser") !== null)).toEqual([true, false]);

    await user.click(screen.getByRole("button", { name: "Lock now" }));
    expect(await screen.findByLabelText("AI password")).toHaveValue("");
    expect(screen.queryByLabelText(/Code from/)).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  test("says of each agent whether it runs, and what to install when its program is not there", async () => {
    state.lock = unlocked;
    state.agent = { ...state.agent, isRunning: true };
    const first = open();
    const agents = within(await screen.findByRole("region", { name: "Agents" }));
    expect(await agents.findByText("Running")).toBeInTheDocument();
    state.agent = { ...state.agent, isRunning: false, problem: { tone: "error", title: "Claude was not found", message: "Install it on the PC.", command: "npm install -g the-agent" } };
    await first.click(screen.getByRole("button", { name: "Lock now" }));
    await first.type(await screen.findByLabelText("AI password"), "a long secret{Enter}");
    expect(await screen.findByText("npm install -g the-agent")).toBeInTheDocument();
    expect(screen.getByText("Not ready")).toBeInTheDocument();
  });

  test("a browser whose trust ended meanwhile asks for the code after the refusal", async () => {
    state.lock = { ...locked, knownDevice: true };
    const user = open();
    await user.type(await screen.findByLabelText("AI password"), "a long secret");
    state.lock = locked;
    server.use(http.post("/api/ai/unlock", () => apiError(400, "This browser is new.")));
    await user.click(screen.getByRole("button", { name: "Unlock" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("This browser is new.");
    expect(await screen.findByLabelText(/Code from/)).toHaveValue("");
    expect(screen.getByLabelText("AI password")).toHaveValue("a long secret");
  });

  test("removing another device keeps AI open, removing this browser locks it", async () => {
    state.lock = unlocked;
    const user = open();
    await user.click(await screen.findByRole("button", { name: "Remove Safari on iOS" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Trusted devices" })).getAllByRole("listitem")).toHaveLength(1));
    expect(screen.getByText(/Unlocked until/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove Chrome on Windows (this browser)" }));
    expect(await screen.findByLabelText(/Code from/)).toBeInTheDocument();
  });

  test("the switch turns AI on and off, and only then is there anything to unlock", async () => {
    state.enabled = false;
    state.lock = { ...locked, step: "off" };
    const user = open();
    await waitFor(async () => expect(await aiSwitch()).toBeEnabled());
    expect(await aiSwitch()).not.toBeChecked();
    expect(screen.queryByLabelText("AI password")).not.toBeInTheDocument();
    await user.click(await aiSwitch());
    expect(await screen.findByLabelText("AI password")).toBeInTheDocument();
    await user.click(await aiSwitch());
    await waitFor(() => expect(screen.queryByLabelText("AI password")).not.toBeInTheDocument());
  });

  test("without a lock it names the command that sets it up", async () => {
    state.lock = { ...locked, step: "notSetUp" };
    open();
    expect(await screen.findByText("npm run ai:lock -- setup")).toBeInTheDocument();
    expect(screen.queryByLabelText("AI password")).not.toBeInTheDocument();
  });

  test("on an address where AI does not work the reason shows and the switch still works", async () => {
    state.lock = { ...locked, step: "elsewhere" };
    open();
    expect(await screen.findByText(/only on this PC or through Tailscale/)).toBeInTheDocument();
    expect(screen.queryByLabelText("AI password")).not.toBeInTheDocument();
    await waitFor(async () => expect(await aiSwitch()).toBeEnabled());
  });
});
