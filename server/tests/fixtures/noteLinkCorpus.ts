/**
 * A vault with every form of link the app can write anew, for moves by the app itself. The captain goes
 * from `Crew/Captain.md` to `Crew/Mira.md`; `Crew` can go into `Maps` as a whole.
 */

const board = (captain: string, card: string, map: string) => `{
\t"nodes":[
\t\t{"id":"a","type":"file","file":"${captain}","x":-0.0,"y":1e2,"width":400,"height":400},
\t\t{"type":"text","text":"see ${card}\\n\\u00e9 \\"quoted\\" [[Ship]]", "id":"b" ,"x":0,"y":0,"width":1,"height":1},
\t\t{"id":"g","type":"group","background":"${map}","label":"[[Captain]]"}
\t],
\t"edges":[ ],  "unknown":{"file":"Crew/Captain.md","nodes":[{"file":"Crew/Captain.md"}]}
}
`;

/** Notes in which only the captain's name differs after the rename. */
const renamed: Record<string, (name: string) => string> = {
  "Forms.md": name => [
    `[[${name}]] [[ ${name} ]] [[${name}.md]] ![[${name}]] [[Crew/${name}]] [[Crew/${name}.md|with ending]]`,
    `[[${name}|the captain]] [[${name}#Past]] [[${name}#Past#Deep|deep]] [[${name}#^dock]] ![[Crew/${name}#^dock|x]] [[${name}#]]`,
    `[m](Crew/${name}.md) [m](<Crew/${name}.md> "a title") [m]( Crew/${name}.md 'single' ) [m](Crew/${name}#Past%20one) [m](./Crew/${name}.md)`,
    `[two\nlines](Crew/${name}.md) [![inner](<Maps/old map.png>)](Crew/${name}.md) [a [nested] label](${name}.md)`,
    "`[[Captain]]` \\[[Captain]] [out](https://example.org/Captain.md) [[#Captain]] [here](#captain) [[Captains]]",
    "```", "[[Captain]]", "```", "~~~md", "[c](Crew/Captain.md)", "~~~",
    `%% [[${name}]] and [c](Crew/${name}.md) %% <!-- [[Captain]] -->`,
    `%%\nover lines [[Crew/${name}|x]]\n%%`,
    '%%ttrpg {"note":"text"} %%', "trailing spaces   ", "", "",
  ].join("\n"),
  "Table.md": name => `| a | b |\n|---|:-:|\n| [[${name}\\|the captain]] | ![[Crew/${name}\\|x]] \\| y |\n| [[${name}]] | [c](Crew/${name}.md) |\n`,
  "Properties.md": name => `---\n# a comment\nlead:   "[[${name}]]"   # the boss\nother: '[[Crew/${name}|x]]'\nlevel: 1.50\ntags: [a, b]\ncrew:\n- "[[${name}]]"\n---\n[[${name}]]\n`,
  "Bom.md": name => `\uFEFF---\nlead: "[[${name}]]"\n---\n[[${name}]]\r\n`,
  "Endings.md": name => `one\r\n[[${name}]]\ntwo\r[[Crew/${name}]]\r\n\r\nno end [[${name}]]`,
  "Crew/Cook.md": name => `[[${name}]] [c](${name}.md) [c](./${name}.md) [c](../Crew/${name}.md)\n`,
  "Lists/Deep/List.md": name => `- [[${name}]]\n  - [c](../../Crew/${name}.md "t")\n> [!note] [[${name}]]\n> [[${name}|q]]\n`,
  "Board.canvas": name => board(`Crew/${name}.md`, `[[${name}|x]] [c](Crew/${name}.md)`, "Maps/old map.png"),
  "Marked.canvas": name => "\uFEFF" + board(`Crew/${name}.md`, `[[${name}]]`, "Maps/old map.png"),
};

/** Files that no link to the captain is in. */
const others: Record<string, string | Buffer> = {
  "Ship.md": "# Ship\n[[Crew/Cook]] ![[face é.png|40]] ![](Maps/old%20map.png)\n",
  "Plain.md": "nothing here\r\n",
  "Act 1/Guard.md": "[[Twin]] ![](map.png)\n",
  "Act 1/Twin.md": "one\n",
  "Act 1/map.png": "map one",
  "Act 2/Twin.md": "two\n",
  "Act 2/map.png": "map two",
  "Act 2/Log.md": "[[Twin]] [[Act 1/Twin]] ![[map.png]] ![](../Act%201/map.png)\n",
  "Maps/old map.png": Buffer.from([0x89, 0x50, 0, 255]),
  "Crew/face é.png": Buffer.from([1, 2, 3]),
  "Crew/Deep/Orders (old).md": "[up](../Cook.md) [[Crew/Cook]] [r](../../Rules/Rules.pdf#page=12)\n",
  "Rules/Rules.pdf": Buffer.from([37, 80, 0, 200]),
  "Mentions.md": "[p](Rules/Rules.pdf) [[Rules.pdf#page=3|rules]] ![e](Crew/face%20%C3%A9.png) ![r](<Crew/face é.png>) [o](Crew/Deep/Orders%20(old).md) [[Board.canvas]]\n",
};

const captain = "# Captain\n## Past\n### Deep\na line ^dock\n[[Crew/Cook]] ![](../Maps/old%20map.png) [[#Past]] [self](Captain.md) [[Captain]]\n";

export const linkCorpus: Record<string, string | Buffer> = {
  ...others,
  ...Object.fromEntries(Object.entries(renamed).map(([path, text]) => [path, text("Captain")])),
  "Crew/Captain.md": captain,
};

/** The corpus after the captain became Mira, to the byte. */
export const corpusWithMira: Record<string, string | Buffer> = {
  ...others,
  ...Object.fromEntries(Object.entries(renamed).map(([path, text]) => [path, text("Mira")])),
  "Crew/Mira.md": captain.replace("(Captain.md)", "(Mira.md)").replace("[[Captain]]", "[[Mira]]"),
};
