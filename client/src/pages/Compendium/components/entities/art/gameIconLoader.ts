import type { IconType } from "react-icons";

// Development and tests use the installed module. Production splits it in gameIconChunks.
export async function loadGameIcon(id: string): Promise<IconType | undefined> {
  const icons = await import("react-icons/gi");
  return Object.hasOwn(icons, id) ? icons[id as Exclude<keyof typeof icons, "default">] : undefined;
}
