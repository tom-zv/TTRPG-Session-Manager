/** Print the private URL to use in Sound Manager's Image path field. */
import { readFile } from "node:fs/promises";
import { importCover } from "../api/gallery/imageStore.js";

const files = process.argv.slice(2);
if (!files.length) throw new Error("Supply at least one image file");
for (const file of files) console.log(await importCover(await readFile(file)));
