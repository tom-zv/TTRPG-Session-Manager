import { describe, expect, test } from "vitest";
import {
  fillTemplate,
  findBrokenTemplateLinks,
  isTemplatePath,
  listTemplates,
  noteTitleFromPath,
  stripLeadingFrontmatter,
} from "./noteTemplate.js";

describe("Template discovery", () => {
  test("recognizes notes inside any Templates folder at any depth or case, including subfolders", () => {
    expect(isTemplatePath("Templates/Session.md")).toBe(true);
    expect(isTemplatePath("templates/Session.md")).toBe(true);
    expect(isTemplatePath("Campaign/TEMPLATES/NPC.md")).toBe(true);
    expect(isTemplatePath("Templates/Combat/Boss.md")).toBe(true);
    expect(isTemplatePath("Campaign/templates/Encounters/Ambush.md")).toBe(true);

    expect(isTemplatePath("Templates.md")).toBe(false);
    expect(isTemplatePath("Sessions/Templates.md")).toBe(false);
    expect(isTemplatePath("My Templates/Session.md")).toBe(false);
    expect(isTemplatePath("Templates_old/Session.md")).toBe(false);
    expect(isTemplatePath("Sessions/Session 1.md")).toBe(false);
  });

  test("lists template entries sorted by name then folder", () => {
    const entries = listTemplates([
      "Sessions/Session 1.md",
      "Templates/Sub/NPC.md",
      "Templates/Session.md",
      "Campaign/templates/NPC.md",
      "Templates.md",
    ]);
    expect(entries).toEqual([
      { path: "Campaign/templates/NPC.md", name: "NPC", folder: "Campaign/templates" },
      { path: "Templates/Sub/NPC.md", name: "NPC", folder: "Templates/Sub" },
      { path: "Templates/Session.md", name: "Session", folder: "Templates" },
    ]);
    expect(noteTitleFromPath("Sessions/Session 12.md")).toBe("Session 12");
  });
});

describe("fillTemplate", () => {
  const fixedNow = new Date(2026, 3, 5, 9, 7, 4); // 2026-04-05 09:07:04 local

  test("replaces {{title}}, {{date}}, {{time}} and valid formatted date/time tokens", () => {
    const source = [
      "# {{title}}",
      "Date: {{date}} | Time: {{time}}",
      "Custom: {{date:DD/MM/YYYY}} {{date:YY.MM.DD}} {{time:HH:mm:ss}} {{date:YYYY-MM-DD HH:mm}}",
    ].join("\n");

    expect(fillTemplate(source, { title: "Session 12", now: fixedNow })).toBe(
      [
        "# Session 12",
        "Date: 2026-04-05 | Time: 09:07",
        "Custom: 05/04/2026 26.04.05 09:07:04 2026-04-05 09:07",
      ].join("\n"),
    );
  });

  test("leaves unknown braces, invalid formats and expressions verbatim without executing anything", () => {
    const source = [
      "Unknown: {{author}} {{}} {{ title }} {{date:}} {{time:}}",
      "Bad format: {{date:MMMM}} {{date:YYYY-MM-DDx}} {{time:H:m}} {{date:---}}",
      "Code-like: {{date:alert(1)}} {{constructor}} {{__proto__}} {{1+1}}",
      "Nested: {{{title}}}",
    ].join("\n");

    expect(fillTemplate(source, { title: "Tavern", now: fixedNow })).toBe(
      [
        "Unknown: {{author}} {{}} {{ title }} {{date:}} {{time:}}",
        "Bad format: {{date:MMMM}} {{date:YYYY-MM-DDx}} {{time:H:m}} {{date:---}}",
        "Code-like: {{date:alert(1)}} {{constructor}} {{__proto__}} {{1+1}}",
        "Nested: {Tavern}",
      ].join("\n"),
    );
  });

  test("fills in a single pass and treats $ sequences in title as literal text", () => {
    expect(fillTemplate("Title: {{title}}", { title: "$& $1 {{date}}", now: fixedNow })).toBe(
      "Title: $& $1 {{date}}",
    );
  });

  test("preserves line endings and untouched bytes around placeholders", () => {
    const source = "\uFEFF---\r\ntitle: {{title}}\r\n---\r\n\nBody {{date}}\r\n";
    expect(fillTemplate(source, { title: "Keep", now: fixedNow })).toBe(
      "\uFEFF---\r\ntitle: Keep\r\n---\r\n\nBody 2026-04-05\r\n",
    );
  });
});

describe("stripLeadingFrontmatter", () => {
  test("strips a leading YAML properties block and reports stripped=true", () => {
    const source = "---\ntags: [session]\n---\n# Heading\nBody\n";
    expect(stripLeadingFrontmatter(source)).toEqual({
      content: "# Heading\nBody\n",
      stripped: true,
    });
  });

  test("handles BOM and CRLF frontmatter", () => {
    const source = "\uFEFF---\r\ntitle: A\r\n---\r\nBody\r\n";
    expect(stripLeadingFrontmatter(source)).toEqual({
      content: "Body\r\n",
      stripped: true,
    });
  });

  test("keeps content without frontmatter and strips only a stray leading BOM", () => {
    expect(stripLeadingFrontmatter("# Heading\n---\nRule\n")).toEqual({
      content: "# Heading\n---\nRule\n",
      stripped: false,
    });
    expect(stripLeadingFrontmatter("\uFEFF# Heading\n")).toEqual({
      content: "# Heading\n",
      stripped: false,
    });
  });
});

describe("findBrokenTemplateLinks", () => {
  const vault = {
    notePaths: ["Templates/Session.md", "Templates/guide.md", "Sessions/Session 1.md", "Lore/World.md"],
    assetPaths: ["assets/map.png", "Templates/local.png"],
  };

  test("reports relative Markdown links and images that fail from the new folder", () => {
    const content = [
      "![Map](../assets/map.png)",
      "![Local](./local.png)",
      "[Guide](./guide.md)",
      "[[World]]",
      "![Web](https://example.com/pic.png)",
    ].join("\n");

    // Moving from Templates/Session.md to vault root breaks ../assets/map.png, ./local.png, and ./guide.md
    expect(findBrokenTemplateLinks(content, "Templates/Session.md", "Session 1.md", vault)).toEqual([
      "../assets/map.png",
      "./local.png",
      "./guide.md",
    ]);

    // Moving from Templates/Session.md to Sessions/Session 1.md keeps ../assets/map.png working, breaks ./local.png and ./guide.md
    expect(findBrokenTemplateLinks(content, "Templates/Session.md", "Sessions/Session 1.md", vault)).toEqual([
      "./local.png",
      "./guide.md",
    ]);

    // Same folder: nothing breaks
    expect(findBrokenTemplateLinks(content, "Templates/Session.md", "Templates/Copy.md", vault)).toEqual([]);
  });
});
