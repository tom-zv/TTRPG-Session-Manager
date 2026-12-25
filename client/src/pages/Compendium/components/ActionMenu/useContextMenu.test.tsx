import { createEvent, fireEvent, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { renderWithProviders } from "src/test/render.js";
import { useContextMenu } from "./useContextMenu.js";

beforeEach(() => installLayoutApis());

/** Rows that open on a click, with a note field and a link in the first; "Remove" takes a row away. */
function Rows() {
  const [names, setNames] = useState(["Mara", "Orin"]);
  const [opened, setOpened] = useState<string[]>([]);
  const menu = useContextMenu<string>(name => names.includes(name) ? {
    label: `Actions for ${name}`,
    items: [
      { label: "Open", onSelect: () => setOpened(all => [...all, `${name} from the menu`]) },
      { label: "Remove", onSelect: () => setNames(all => all.filter(other => other !== name)) },
    ],
  } : null);
  return (
    <>
      <ul>
        {names.map(name => (
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a list row, as the app has them
          <li key={name} onContextMenu={event => menu.open(event, name)}>
            <button type="button" onClick={() => setOpened(all => [...all, name])}>{name}</button>
            <input aria-label={`Note on ${name}`} />
            <a href="/sheet">Sheet of {name}</a>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => setNames([])}>Clear</button>
      <output>{opened.join(", ")}</output>
      {menu.menu}
    </>
  );
}

/** Right-clicks, and tells whether the browser's own menu was kept. */
function rightClick(target: HTMLElement, init: MouseEventInit = {}): boolean {
  const event = createEvent.contextMenu(target, { button: 2, clientX: 40, clientY: 60, ...init });
  fireEvent(target, event);
  return !event.defaultPrevented;
}

test("a right click opens the row's menu in place of the browser's, and an entry acts on that row only", async () => {
  const user = userEvent.setup();
  renderWithProviders(<Rows />);

  expect(rightClick(screen.getByRole("button", { name: "Orin" }))).toBe(false);
  const menu = within(screen.getByRole("menu", { name: "Actions for Orin" }));
  expect(menu.getByRole("menuitem", { name: "Open" })).toHaveFocus();
  await user.click(menu.getByRole("menuitem", { name: "Open" }));

  expect(screen.queryByRole("menu")).toBeNull();
  // The click in the menu is not also one on the row.
  expect(screen.getByRole("status")).toHaveTextContent(/^Orin from the menu$/);
});

test("the browser's menu stays over text fields and links, and with Shift", () => {
  renderWithProviders(<Rows />);
  expect(rightClick(screen.getByRole("textbox", { name: "Note on Mara" }))).toBe(true);
  expect(rightClick(screen.getByRole("link", { name: "Sheet of Mara" }))).toBe(true);
  expect(rightClick(screen.getByRole("button", { name: "Mara" }), { shiftKey: true })).toBe(true);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("Escape closes the menu and gives focus back to where it was; Shift+F10 opens it there too", async () => {
  const user = userEvent.setup();
  renderWithProviders(<Rows />);
  const mara = screen.getByRole("button", { name: "Mara" });
  mara.focus();

  // What a browser sends for the menu key or Shift+F10: no right button.
  expect(rightClick(mara, { button: 0, shiftKey: true, clientX: 0, clientY: 0 })).toBe(false);
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Remove" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(mara).toHaveFocus();
});

test("a right click on another row moves the menu to it, and the menu goes when its row does", () => {
  renderWithProviders(<Rows />);
  rightClick(screen.getByRole("button", { name: "Mara" }));
  rightClick(screen.getByRole("button", { name: "Orin" }));
  expect(screen.getAllByRole("menu")).toEqual([screen.getByRole("menu", { name: "Actions for Orin" })]);

  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.queryByRole("menu")).toBeNull();
});
