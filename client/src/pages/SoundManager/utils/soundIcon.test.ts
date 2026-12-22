import { expect, it } from "vitest";
import { catalogIcons } from "shared/domain/encounters/dnd5e/catalogIcons.js";
import { SOUND_ICONS, soundIcon } from "./soundIcon.js";

it("names only icons the app can load", () => {
  expect(SOUND_ICONS.filter((icon) => !catalogIcons.has(icon))).toEqual([]);
});

it("reads the thing that makes the sound, not another word in the name", () => {
  expect(soundIcon("Iron key turns")).toBe("GiKey");
  expect(soundIcon("Hooves on stone")).toBe("GiHorseshoe");
  expect(soundIcon("Crossbow snaps")).toBe("GiCrossbow");
  expect(soundIcon("Shield rings")).toBe("GiVibratingShield");
});

it("leaves a name without an icon when a word only starts like a known one", () => {
  for (const name of ["Battle drums", "Keyboard", "Forced march", "Crowd sighs"]) {
    expect(soundIcon(name)).toBeUndefined();
  }
});
