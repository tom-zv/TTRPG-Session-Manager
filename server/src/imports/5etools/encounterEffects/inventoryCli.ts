import { scanInventory } from "./inventory.js";

try {
  const { candidates, ...summary } = await scanInventory();
  console.log(JSON.stringify({ ...summary, total: candidates.length }, null, 2));
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
