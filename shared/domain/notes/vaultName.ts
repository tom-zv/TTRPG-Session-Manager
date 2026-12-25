/** Names the app gives to files and folders in the vault, which also has to open on Windows and in Obsidian. */
import { nameOf, scanReferences } from "./noteReferences.js";

const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
const MAX_NAME_LENGTH = 240;

/** Why Windows or Obsidian would refuse a file or folder with this name, or null. */
export function diskNameProblem(name: string): string | null {
  if (name.trim() === "") return "Enter a name";
  if (name.startsWith(".")) return "A name cannot start with a dot: such files are hidden";
  const bad = /[*"\\/<>:|?]/.exec(name);
  if (bad) return `A name cannot contain ${bad[0]}`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return "A name cannot contain control characters";
  if (/[. ]$/.test(name) || name.startsWith(" ")) return "A name cannot start or end with a space, or end with a dot";
  if (DEVICE.test(name)) return `Windows does not allow the name ${name}`;
  if (name.length > MAX_NAME_LENGTH) return `A name can have at most ${MAX_NAME_LENGTH} characters`;
  return null;
}

/** Why a new file or folder should not get this name: also what no link could spell. */
export function newNameProblem(name: string): string | null {
  const problem = diskNameProblem(name);
  if (problem) return problem;
  const bad = /[#^[\]]/.exec(name);
  if (bad) return `A name cannot contain ${bad[0]}, because no link could lead there`;
  const link = `[[${name}]]`;
  const [found] = scanReferences(link).references;
  return found?.target === name && found.range.end === link.length ? null : "No link could be written to that name";
}

/** The part of a file's name after the last dot, with the dot; empty for a folder or a name without one. */
export function fileSuffix(path: string): string {
  const name = nameOf(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot) : "";
}
