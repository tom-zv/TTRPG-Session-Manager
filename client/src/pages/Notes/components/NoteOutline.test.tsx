import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useRef } from "react";
import { expect, test, vi } from "vitest";
import { NoteOutline } from "./NoteOutline.js";

const VIEW_HEIGHT = 500;
const TOPS = { "1": 0, "5": 300, "9": 600 };
const headings = [
  { line: "1", label: "Arrival", level: 2, children: [] },
  { line: "5", label: "The flats", level: 2, children: [] },
  { line: "9", label: "Treasure", level: 2, children: [] },
];

/** jsdom lays nothing out: a note 1200 px high in a view of 500, whose headings move as it scrolls. */
function Note() {
  const bodyRef = useRef<HTMLDivElement>(null);
  const layOut = (body: HTMLDivElement | null) => {
    bodyRef.current = body;
    if (!body) return;
    Object.defineProperties(body, { scrollHeight: { value: 1200 }, clientHeight: { value: VIEW_HEIGHT } });
    body.getBoundingClientRect = () => new DOMRect(0, 0, 800, VIEW_HEIGHT);
    for (const heading of body.querySelectorAll<HTMLElement>("[data-heading-line]")) {
      const top = TOPS[heading.dataset.headingLine as keyof typeof TOPS];
      heading.getBoundingClientRect = () => new DOMRect(0, top - body.scrollTop, 800, 30);
    }
  };
  return (
    <>
      <div ref={layOut} role="document">
        {headings.map(({ line, label }) => <h2 key={line} data-heading-line={line}>{label}</h2>)}
      </div>
      <NoteOutline headings={headings} bodyRef={bodyRef} follows onSelect={vi.fn()} />
    </>
  );
}

const current = () => screen.getAllByRole("button").filter(item => item.hasAttribute("aria-current")).map(item => item.textContent);

test("The outline marks the section being read, and a heading chosen in it until the GM scrolls by hand", async () => {
  render(<Note />);
  const body = screen.getByRole("document");
  await waitFor(() => expect(current()).toEqual(["Arrival"]));

  body.scrollTop = 280;
  fireEvent.scroll(body);
  await waitFor(() => expect(current()).toEqual(["The flats"]));

  // The jump ends where another section would count as the one being read.
  await userEvent.click(screen.getByRole("button", { name: "Treasure" }));
  body.scrollTop = 290;
  fireEvent.scroll(body);
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect(current()).toEqual(["Treasure"]);

  fireEvent.wheel(body);
  fireEvent.scroll(body);
  await waitFor(() => expect(current()).toEqual(["The flats"]));

  body.scrollTop = 700;
  fireEvent.scroll(body);
  await waitFor(() => expect(current()).toEqual(["Treasure"]));
});
