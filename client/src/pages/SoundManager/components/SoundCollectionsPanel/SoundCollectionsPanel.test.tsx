import { fireEvent, screen } from "@testing-library/react";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { RouterProbe, go } from "src/test/routerProbe.js";
import { AudioProvider } from "../../services/AudioService/index.js";
import SoundCollectionsPanel, { useSoundDecks } from "./SoundCollectionsPanel.js";

const Decks = () => <SoundCollectionsPanel {...useSoundDecks()} />;

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);

test("the resize handle catches presses only while the Sound Manager is showing", async () => {
  installLayoutApis();
  server.use(http.get("/api/audio/*", () => json([])));
  renderWithProviders(
    <KeyboardShortcutsProvider>
      <AudioProvider><Decks /></AudioProvider>
      <RouterProbe />
    </KeyboardShortcutsProvider>,
    { route: "/sound-manager", user: testUser() },
  );
  await screen.findByRole("separator", { name: "Resize soundboard and ambience" });

  // jsdom's zero-size layout puts every press on the handle; the library cancels a press it catches.
  const isCaught = () => {
    const caught = !fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    return caught;
  };
  expect(isCaught()).toBe(true);
  await go("/notes");
  expect(isCaught()).toBe(false);
  await go("/sound-manager");
  expect(isCaught()).toBe(true);
});
