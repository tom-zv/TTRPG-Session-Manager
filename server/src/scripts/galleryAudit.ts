/** Check private media without changing files or database rows. */
import { corePool } from "../db.js";
import { assets } from "../api/gallery/galleryModel.js";
import { reconcile } from "../api/gallery/galleryFiles.js";

try {
  const report = await reconcile(await assets(corePool));
  console.log(JSON.stringify(report, null, 2));
  if (report.incomplete.length) process.exitCode = 1;
} finally {
  await corePool.end();
}
