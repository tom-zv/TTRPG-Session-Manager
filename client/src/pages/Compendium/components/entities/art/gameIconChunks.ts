import { readFile } from "node:fs/promises";
import type { Plugin } from "vite";

const groupSize = 32;

// Keep the normal named imports tree-shakable. The catalog needs every export, but a board
// generally uses only a few. Group adjacent names so a page of search results can share a chunk.
export function gameIconChunks(catalogIcons: ReadonlySet<string>): Plugin {
  const chunks = new Map<string, string>();
  return {
    name: "game-icon-chunks",
    apply: "build",
    enforce: "pre",
    resolveId(id) {
      if (chunks.has(id)) return id;
    },
    async load(id) {
      if (chunks.has(id)) return chunks.get(id);
      if (!id.endsWith("/entities/art/gameIconLoader.ts")) return;
      const entry = await this.resolve("react-icons/gi", id);
      if (!entry) this.error("Unable to resolve Game Icons");
      this.addWatchFile(entry.id);
      const source = await readFile(entry.id, "utf8");
      const icons = new Map<string, string>();
      const imports: string[] = [];
      // react-icons emits standalone named functions and shared imports. Fail the build
      // if the package changes shape or an allowlisted icon no longer has a drawing.
      for (const node of this.parse(source).body) {
        const code = source.slice(node.start, node.end);
        if (node.type === "ImportDeclaration") imports.push(code);
        else if (node.type === "ExportNamedDeclaration" && node.declaration?.type === "FunctionDeclaration" && node.declaration.id) {
          icons.set(node.declaration.id.name, code);
        } else if (node.type !== "EmptyStatement") this.error("Unexpected Game Icons module structure");
      }
      const keys = [...catalogIcons].filter(key => key.startsWith("Gi")).sort();
      const groups: string[] = [];
      for (let i = 0; i < keys.length; i += groupSize) {
        const group = keys.slice(i, i + groupSize);
        // Resolve the original relative imports alongside the installed entry.
        const file = entry.id + ".icons-" + i + ".mjs";
        const declarations = group.map(key => icons.get(key) ?? this.error("Missing Game Icon " + key));
        chunks.set(file, [...imports, ...declarations].join("\n"));
        groups.push(`if (id <= "${group.at(-1)}") return (await import(${JSON.stringify(file)}))[id];`);
      }
      return `export async function loadGameIcon(id) { ${groups.join("\n")} }`;
    },
    generateBundle(_options, bundle) {
      const groups = Object.values(bundle).filter(file =>
        file.type === "chunk" && file.isDynamicEntry && file.facadeModuleId && chunks.has(file.facadeModuleId));
      if (!groups.length || groups.length !== chunks.size) this.error("Expected separate dynamic Game Icon groups");
    },
  };
}
