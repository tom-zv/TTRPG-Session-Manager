import { act, fireEvent, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { audioCollection, audioFile, audioMacro, controlSources, flushLookups, loadAll } from "src/test/audio.js";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { renderWithProviders } from "src/test/render.js";
import { AudioProvider } from "../../services/AudioService/AudioContext.js";
import { sfxModule } from "../../services/AudioService/playback.js";
import { resolveAudioSource } from "../../services/AudioService/utils/pathResolvers.js";
import { SoundPad } from "./SoundPad.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../../services/AudioService/utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

// The same id for a file and a macro, as the two tables allow.
const file = audioFile(5, { name: "Door", audioType: "sfx", duration: 100 });
const macro = {
  ...audioMacro(5, [audioFile(1, { duration: 4 }), audioFile(2, { duration: 4, delay: 6000 })]),
  name: "Storm",
  duration: 10,
};
const board = audioCollection(1, "sfx", [file, macro]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "requestAnimationFrame", "cancelAnimationFrame"] });
  resetFakeHowls();
  controlSources(vi.mocked(resolveAudioSource));
  installLayoutApis();
  // In place of the shared stub, whose animations drop the position the pad sets on them.
  // jsdom has no Web Animations.
  HTMLElement.prototype.animate = () => ({ currentTime: 0, cancel() {}, pause() {} }) as unknown as Animation;
});

afterEach(() => {
  sfxModule.reset();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.useRealTimers();
});

const pad = (item: typeof file | typeof macro, props: Partial<ComponentProps<typeof SoundPad>> = {}) => (
  <SoundPad
    item={item}
    collection={board}
    isSelected={false}
    isPlaying
    selectedItems={[]}
    onActivate={() => {}}
    onEdit={() => {}}
    removeItems={() => {}}
    onDeleteFiles={() => {}}
    syncedAt={0}
    {...props}
  />
);

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** The time is split so a narrow pad can hide its total. */
const time = (text: string) => screen.getByText((_, element) => element?.textContent === text);

test("a macro pad counts from its start over its mix length, apart from a file with its id", async () => {
  renderWithProviders(
    <KeyboardShortcutsProvider><AudioProvider>{pad(macro)}</AudioProvider></KeyboardShortcutsProvider>,
  );
  await act(async () => {
    void sfxModule.playFile(file);
    void sfxModule.playMacro(macro);
    await flushLookups();
    loadAll(100);
  });

  // Past the first member's end of hearing and into the second's delay.
  await pass(5500);
  expect(time("0:05 / 0:10")).toBeVisible();
  await pass(8000);
  expect(time("0:10 / 0:10")).toBeVisible();

  await act(async () => {
    void sfxModule.playMacro(macro);
    await flushLookups();
  });
  await pass(1500);
  expect(time("0:01 / 0:10")).toBeVisible();
});

const emptyMacro = { ...audioMacro(9, []), name: "Blank" };
const renderPad = (props: Partial<ComponentProps<typeof SoundPad>>) => {
  vi.useRealTimers();
  renderWithProviders(
    <KeyboardShortcutsProvider><AudioProvider>{pad(emptyMacro, props)}</AudioProvider></KeyboardShortcutsProvider>,
  );
};

test("an empty macro pad opens its editor on click or Enter, and offers nothing to play", async () => {
  const onEdit = vi.fn();
  const onActivate = vi.fn();
  renderPad({ isPlaying: false, onEdit, onActivate });
  const user = userEvent.setup();

  expect(screen.getByText("Add sounds")).toBeVisible();
  expect(screen.queryByText("0:00")).not.toBeInTheDocument();
  expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  const trigger = screen.getByRole("button", { name: "Add sounds to Blank" });
  await user.click(trigger);
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(onEdit.mock.calls).toEqual([[emptyMacro], [emptyMacro]]);
  expect(onActivate).not.toHaveBeenCalled();

  fireEvent.click(trigger, { ctrlKey: true });
  fireEvent.click(trigger, { shiftKey: true });
  expect(onActivate).toHaveBeenCalledTimes(2);
  expect(onEdit).toHaveBeenCalledTimes(2);

  await user.click(screen.getByRole("button", { name: "Actions for Blank" }));
  expect(screen.getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual(["Edit", "Remove"]);
});

test("a running macro whose sounds are gone can still be stopped", async () => {
  const onActivate = vi.fn();
  const onEdit = vi.fn();
  renderPad({ isPlaying: true, onActivate, onEdit });
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "Stop Blank" }));
  expect(onActivate).toHaveBeenCalledTimes(1);
  expect(onEdit).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Actions for Blank" }));
  expect(screen.getByRole("menuitem", { name: "Stop" })).toBeVisible();
});
