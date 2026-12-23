import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { BrowserList } from "./BrowserList.js";

type Record = { id: number; name: string };
const records = Array.from({ length: 500 }, (_, index): Record => ({ id: index + 1, name: `Record ${index + 1}` }));
const getId = (record: Record) => record.id;
const renderRow = (record: Record) => record.name;

const scrolled: (string | null)[] = [];
const { scrollIntoView } = Element.prototype;
afterEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
  scrolled.length = 0;
});

function List({ items = records, first = null }: { items?: readonly Record[]; first?: number | null }) {
  const [selectedId, setSelectedId] = useState(first);
  return (
    <KeyboardShortcutsProvider>
      <BrowserList items={items} getId={getId} renderRow={renderRow} label="Records" idPrefix="record"
        selectedId={selectedId} onSelect={setSelectedId} onActivate={vi.fn()} />
    </KeyboardShortcutsProvider>
  );
}

const renderList = (props: Parameters<typeof List>[0] = {}) => {
  Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.textContent); };
  return render(<List {...props} />);
};

test("a long list ends up with every record, and End selects and shows the last", async () => {
  renderList();
  expect(screen.getAllByRole("option")).toHaveLength(500);
  screen.getByRole("listbox").focus();
  await userEvent.keyboard("{End}");
  const last = screen.getByRole("option", { name: "Record 500", selected: true });
  expect(screen.getByRole("listbox")).toHaveAttribute("aria-activedescendant", last.id);
  expect(scrolled).toEqual(["Record 500"]);
});

test("a record opened from a link far down the list is scrolled to once, and a filter does not scroll again", () => {
  const { rerender } = renderList({ first: 450 });
  expect(scrolled).toEqual(["Record 450"]);
  rerender(<List items={records.slice(0, 10)} first={450} />);
  rerender(<List first={450} />);
  expect(screen.getAllByRole("option")).toHaveLength(500);
  expect(scrolled).toEqual(["Record 450"]);
});
