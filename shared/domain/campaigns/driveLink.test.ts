import { describe, expect, it } from "vitest";
import { DRIVE_URL_MAX_LENGTH, driveFolderUrlProblem } from "./driveLink.js";

describe("driveFolderUrlProblem", () => {
  it.each([
    "https://drive.google.com/drive/folders/1AbC-d_E",
    "https://drive.google.com/drive/folders/1AbC-d_E/",
    "https://drive.google.com/drive/u/1/folders/1AbC?usp=sharing",
    "https://drive.google.com/drive/folders/1AbC?resourcekey=0-xyz&usp=drive_link",
  ])("accepts the folder link %s", (link) => {
    expect(driveFolderUrlProblem(link)).toBeNull();
  });

  it.each([
    ["not a link", "Enter a Google Drive folder link"],
    ["http://drive.google.com/drive/folders/1AbC", "The Drive link must start with https://"],
    ["javascript:alert(1)", "The Drive link must start with https://"],
    ["https://drive.google.com.evil.test/drive/folders/1AbC", "The link must be on drive.google.com"],
    ["https://user@drive.google.com/drive/folders/1AbC", "The link must be on drive.google.com"],
    ["https://docs.google.com/document/d/1AbC/edit", "The link must be on drive.google.com"],
    ["https://drive.google.com/file/d/1AbC/view", "The link must open a Drive folder (…/drive/folders/…)"],
  ])("refuses %s", (link, problem) => {
    expect(driveFolderUrlProblem(link)).toBe(problem);
  });

  it("refuses a link over the length limit", () => {
    const link = `https://drive.google.com/drive/folders/1AbC?x=${"a".repeat(DRIVE_URL_MAX_LENGTH)}`;
    expect(driveFolderUrlProblem(link)).toMatch(/limited/);
  });
});
