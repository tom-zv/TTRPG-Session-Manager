/*
 * Ported from src/services/campaign-prompts.ts of the owner's fork of obsidian-agent-client
 * (Copyright 2025-2026 RAIT-09, Apache-2.0, see licenses/obsidian-agent-client/).
 * Changed: the template note with Obsidian's buttons is left out, and table mode is a profile note.
 */
import { AI_PROFILE_FOLDER, AI_PROMPT_FOLDER } from "shared/domain/ai/library.js";

const HOUSE_RULES =
  "Follow this vault's own instructions for agents where they say how session notes, prep, timelines and quest notes are kept. They take priority over the defaults below.";

const prompt = (name: string, content: string) => ({ path: `${AI_PROMPT_FOLDER}/${name}.md`, content });

export const STARTER_NOTES: readonly { path: string; content: string }[] = [
  prompt("Session recap", `---
description: Write up the session in this note and update the notes it touched
---
Write up the game session recorded in \`{{activeNote}}\`.

${HOUSE_RULES}

1. Read \`{{activeNote}}\` in full, and any session log or handout it links. It is the record of what was played. Prep notes say what was planned, not what happened: use them to resolve names, never as evidence of events.
2. In that note, add or update a **What happened** section: the events in order, decisions the party made, outcomes, information revealed, and relationships that changed. Link every PC, NPC, place, faction and quest involved.
3. Add or update a **Follow-up** section: open questions, promises made, debts, and consequences that are now due.
4. Add a **Previously on** read-aloud of four to six sentences for the start of next session. Include only what the party saw or learned at the table. Leave out secrets, future prep and anything the players have not earned.
5. Find every NPC, place, faction, quest and timeline note this session changed. In each, make the smallest edit that records the change and name this session as the source. Do not rewrite prose that is still true.
6. Do not invent facts. Where the session note is unclear, leave the other notes alone and list the question for the GM.

When you are done, report:
- each note you changed, with one line on what changed;
- anything in the session that conflicts with what the vault already said, with links to both sides;
- questions the GM needs to answer.

Every edit shows up in this chat's change review, where the GM can read it and put any note back.
`),
  prompt("Canon check", `---
description: Check this note or selection against the rest of the vault for contradictions
readOnly: true
---
Check new campaign material against the rest of the vault for contradictions. Do not edit any file.

${HOUSE_RULES}

Material to check: the text selected below, or the whole of \`{{activeNote}}\` if nothing is selected.

<selection>
{{selection}}
</selection>

1. List the checkable claims in the material: names and titles, dates and ages, distances and travel times, who is alive or dead, who knows what, who owes what to whom, relationships, and rules of magic or the setting.
2. For each claim, search the vault. Use the vault's search tool if one is available, then open the source notes and read the passage itself. Search results can be stale.
3. Weigh the sources. A played session outranks prep. A later record outranks an earlier one. A note about the thing itself outranks a passing mention.

Report in three parts:
- **Contradictions**: the claim, the note that disagrees as a [[wikilink]], the passage quoted, and which side is more likely canon and why.
- **New canon**: facts the material introduces that the vault does not record anywhere yet. These are not errors; list them so the GM can confirm them.
- **Checked and consistent**: one line each.

If you could not check a claim, say so. Do not guess.
`),
  prompt("Prep - Open threads", `---
description: List the unresolved threads worth bringing into the next session
readOnly: true
---
List the unresolved threads the GM could bring into the next session. Do not edit any file.

${HOUSE_RULES}

Start from \`{{activeNote}}\`, the most recent session notes and the quest notes. For each thread give: what is unresolved, who cares about it, what happens if the party ignores it, and the note it comes from as a [[wikilink]]. Separate what was played from what is only planned. Put the threads with a clock running first.
`),
  prompt("Prep - NPCs in play", `---
description: Who is likely to appear next session, with what they want
readOnly: true
---
List the NPCs likely to appear next session, given \`{{activeNote}}\` and the most recent session notes. Do not edit any file.

${HOUSE_RULES}

For each NPC give: what they want right now, what they know that the party does not, how they last left things with the party, a one-line voice or mannerism if the vault records one, and their note as a [[wikilink]]. Do not invent traits the vault does not record; mark gaps as gaps.
`),
  {
    path: `${AI_PROFILE_FOLDER}/At the table.md`,
    content: `---
model: sonnet
readOnly: true
folders: []
---
You are answering quick lookups for a GM in the middle of a session. Lead with the answer in one to three lines, then name the note it comes from as a [[wikilink]]. If the vault does not say, say that plainly; never invent a fact. Say when something was only planned and not played.
`,
  },
];
