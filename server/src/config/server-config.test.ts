import { expect, test } from "vitest";
import { resolveAppPublicUrl } from "./server-config.js";

test("the address for invitation links is a web address without its path, or not set", () => {
  expect(resolveAppPublicUrl({})).toBeNull();
  expect(resolveAppPublicUrl({ APP_PUBLIC_URL: " " })).toBeNull();
  expect(resolveAppPublicUrl({ APP_PUBLIC_URL: "https://pc.tail.ts.net:8443/ " })).toBe("https://pc.tail.ts.net:8443");
  for (const wrong of ["pc.tail.ts.net", "localhost:5173", "ftp://pc"]) {
    expect(() => resolveAppPublicUrl({ APP_PUBLIC_URL: wrong })).toThrow(/APP_PUBLIC_URL must start with/);
  }
});
