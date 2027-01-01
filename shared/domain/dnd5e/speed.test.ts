import { expect, test } from "vitest";
import { speed, speedConditions } from "./speed.js";
import { speedChangeText, validStatChanges, type SpeedChange } from "./statChange.js";

const reason = (id: string, ...rows: SpeedChange[]) => ({ id, source: id, rows });
const add = (amount: number): SpeedChange => ({ to: "speed", kind: "add", amount });
const slow = reason("Slow", { to: "speed", kind: "times", by: 0.5 });
const haste = reason("Haste", { to: "speed", kind: "times", by: 2 });
const fly = reason("Fly", { kind: "gives", to: "speed", mode: "fly", amount: 60, hover: true });
const walk = { walk: 30 };

test("grants precede additions, factors combine before rounding and a limit stops every mode", () => {
  const fast = reason("Longstrider", add(10));
  expect(speed(walk, [fast, fly]).modes).toEqual({ walk: 40, fly: 70 });
  expect(speed(walk, [slow, reason("Exhaustion", add(-5))]).modes.walk).toBe(12);
  expect(speed({ walk: 31 }, [slow, haste, haste]).modes.walk).toBe(31);
  expect(speed(walk, [fast, fly, reason("Grappled", { to: "speed", kind: "atMost", amount: 0 })]).modes).toEqual({ walk: 0, fly: 0 });
  expect(speed(walk, [reason("Frost", add(-10), add(-5)), reason("Frost", add(-10))]).modes.walk).toBe(15);
});

test("flight can hover, a walking limit cannot stop it and unknown modes cannot be granted", () => {
  expect(validStatChanges(fly.rows)).toBe(true);
  for (const mode of ["swim", "hover"]) expect(validStatChanges([{ ...fly.rows[0], mode }])).toBe(false);
  expect(speed(walk, [fly, reason("Stop", { to: "speed", kind: "atMost", amount: 0, only: { modes: ["walk"] } })]).modes).toEqual({ walk: 0, fly: 60 });
});

test("every stop holds even new flight at zero until its last cause goes", () => {
  const changes = [fly, reason("Longstrider", add(10))];
  for (const name of ["Grappled", "restrained", "paralyzed", "petrified", "unconscious"]) {
    expect(speed(walk, [...changes, ...speedConditions([{ name }])]).modes).toEqual({ walk: 0, fly: 0 });
  }
  expect(speed(walk, [...changes, ...speedConditions([{ name: "stunned" }])]).modes).toEqual({ walk: 40, fly: 70 });
  expect(speed(walk, [slow, ...speedConditions([], 1)]).modes.walk).toBe(12);
});

test("only the fastest flight counts, and a slower grant cannot lend it hover", () => {
  const wings = reason("Wings", { kind: "gives", to: "speed", mode: "fly", amount: 90 });
  for (const reasons of [[fly, wings], [wings, fly]]) {
    const { modes, card } = speed(walk, reasons);
    expect(modes.fly).toBe(90);
    expect(card.counts.map(line => line.source)).toEqual(["Wings"]);
    expect(card.lost.map(line => line.source)).toEqual(["Fly"]);
  }
});

test("a walk-only bonus reaches relative grants once and leaves fixed flight alone", () => {
  const boots = reason("Boots", { to: "speed", kind: "add", amount: 10, only: { modes: ["walk"] } });
  const climb = reason("Spider Climb", { kind: "gives", to: "speed", mode: "climb", amount: "walk" });
  const swim = reason("Fins", { kind: "gives", to: "speed", mode: "swim", amount: "walk x2" });
  expect(speed(walk, [boots, climb, swim, fly, reason("Longstrider", add(10))]).modes).toEqual({ walk: 50, climb: 50, swim: 90, fly: 70 });
});

test("the fastest way to move is chosen with what only the walk gets", () => {
  const song = reason("Bladesong", { to: "speed", kind: "add", amount: 10, only: { modes: ["walk"] } });
  const wings = reason("Owlin", { kind: "gives", to: "speed", mode: "fly", amount: "walk" });
  const boots = reason("Winged Boots", { kind: "gives", to: "speed", mode: "fly", amount: 30 });
  for (const reasons of [[song, wings, boots], [boots, wings, song]]) {
    const { modes, card } = speed(walk, reasons);
    expect(modes).toEqual({ walk: 40, fly: 40 });
    expect(card.lost.map(line => line.source)).toEqual(["Winged Boots"]);
  }
  const fins = reason("Fins", { kind: "gives", to: "speed", mode: "swim", amount: "walk" });
  expect(speed({ walk: 30, swim: 35 }, [fins, song]).modes.swim).toBe(40);
  expect(speed({ walk: 30, swim: 45 }, [fins, song]).modes.swim).toBe(45);
});

test("a changing distance has a unit on every amount", () => {
  expect(speedChangeText({ kind: "add", to: "speed", amount: { by: "slot", steps: [[3, 20], [4, 25]] } }))
    .toBe("Speed +20 ft from a slot of level 3 (+25 ft from a slot of level 4)");
});
