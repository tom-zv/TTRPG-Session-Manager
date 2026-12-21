import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import { BUILT_IN_VOCABULARY } from "shared/DTO/dnd5eLibrary/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PlayTab } from "src/pages/Compendium/components/pcSheet/play/PlayTab.js";
import { boundNeris } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { renderSheet } from "src/pages/Compendium/components/pcSheet/testSupport/renderSheet.js";
import { ConditionIcon } from "./ConditionIcon.js";

test("all fifteen conditions have named compact and detailed art with local gradient references", () => {
  const codes = BUILT_IN_VOCABULARY.condition.filter(code => code !== "disease");
  const icons = (size: number) => [...codes, "grappled" as const].map((code, index) =>
    <ConditionIcon key={index} code={code} size={size} />,
  );
  const view = render(<>{icons(24)}</>);
  const compact = screen.getAllByRole("img");
  expect(compact).toHaveLength(16);
  for (const icon of compact) {
    expect(icon).toHaveAccessibleName();
    expect(icon.querySelector("path")).toBeInTheDocument();
    expect(icon.querySelector("linearGradient")).toBeNull();
  }

  view.rerender(<>{icons(40)}</>);
  expect(screen.getAllByRole("img", { name: "Grappled" })).toHaveLength(2);
  const gradients = screen.getAllByRole("img").map(icon => {
    const id = icon.querySelector("linearGradient")?.id;
    expect(id).toBeTruthy();
    const paints = icon.querySelectorAll('[fill^="url"]');
    expect(paints.length).toBeGreaterThan(0);
    for (const paint of paints) expect(paint).toHaveAttribute("fill", `url(#${id})`);
    return id;
  });
  expect(new Set(gradients).size).toBe(16);
  view.rerender(<>{icons(48)}</>);
  expect(screen.getAllByRole("img").map(icon => icon.querySelector("linearGradient")?.id)).toEqual(gradients);
});

test("a bound PC can inspect live reminders alongside a custom curse without editing vitals", async () => {
  installMatchMedia(1280);
  installLayoutApis();
  const user = userEvent.setup();
  const sheet = {
    ...boundNeris,
    vitals: { ...boundNeris.vitals, conditions: boundNeris.vitals.conditions.map(c => ({ ...c, name: "Moon curse" })) },
  };
  renderSheet(<PlayTab layout="wide" />, { sheet });
  const status = within(screen.getByRole("list", { name: "Status" }));
  expect(status.getByText("Moon curse")).not.toHaveRole("button");
  expect(status.getByRole("button", { name: "Exhaustion 1" })).toBeEnabled();
  expect(status.getByText("Reaction used")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^(Edit conditions|Damage|Heal)$/ })).toBeNull();
  await user.click(status.getByRole("button", { name: "Prone" }));
  expect(screen.getByRole("article", { name: "Prone" })).toHaveTextContent(/crawl/i);
});

test("the ivory set draws all fifteen silhouettes in one tone with their own mask references", () => {
  const codes = BUILT_IN_VOCABULARY.condition.filter(code => code !== "disease");
  render(<>{codes.map(code => <ConditionIcon key={code} code={code} size={19} tone="ivory" />)}</>);
  const icons = screen.getAllByRole("img");
  expect(icons).toHaveLength(15);
  const masks = icons.flatMap(icon => [...icon.querySelectorAll("mask")].map(mask => mask.id));
  expect(new Set(masks).size).toBe(masks.length);
  for (const icon of icons) {
    expect(icon.querySelector("path")).toBeInTheDocument();
    for (const use of icon.querySelectorAll("[mask]")) expect(masks).toContain(use.getAttribute("mask")?.slice(5, -1));
    expect(icon.querySelector('[fill^="#"]:not([fill="#000"])')).toBeNull();
  }
});
