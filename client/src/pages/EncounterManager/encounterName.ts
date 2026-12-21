/** Match the create endpoint. HTML maxLength counts UTF-16 units and truncates pasted drafts. */
export function encounterNameError(draft: string): string {
  const name = draft.trim();
  if (!name) return "Enter an encounter name.";
  if (/[\uD800-\uDFFF]/u.test(name)) return "Remove the incomplete character from the encounter name.";
  if (Array.from(name).length > 128) return "Use at most 128 characters for the encounter name.";
  return "";
}
