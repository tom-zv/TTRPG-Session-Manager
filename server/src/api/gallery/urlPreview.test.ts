import { Readable } from "node:stream";
import type { IncomingMessage, RequestOptions } from "node:http";
import sharp from "sharp";
import { beforeEach, expect, test, vi } from "vitest";
import { GALLERY_LIMITS } from "shared/domain/gallery/gallery.js";
import { urlPreview } from "./urlPreview.js";

const network = vi.hoisted(() => ({
  resolve: vi.fn<(name: string) => Promise<{ address: string; family: number }[]>>(),
  request: vi.fn<(url: URL, options: RequestOptions, receive: (response: IncomingMessage) => void) => Readable>(),
}));
vi.mock("node:dns/promises", () => ({ lookup: network.resolve }));
vi.mock("node:https", () => ({ get: network.request }));

function response(statusCode: number, chunks: Buffer[], location?: string) {
  network.request.mockImplementationOnce((_url, _options, receive) => {
    const stream = Object.assign(Readable.from(chunks), { statusCode, headers: { location } });
    receive(stream as IncomingMessage);
    return stream;
  });
}

beforeEach(() => {
  network.request.mockReset();
  network.resolve.mockReset().mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
});

test("preview returns exactly the downloaded bytes and pins the checked address", async () => {
  const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: "#567" } }).jpeg().toBuffer();
  response(200, [bytes.subarray(0, 8), bytes.subarray(8)]);
  const preview = await urlPreview("https://art.example/picture");
  expect(preview).toEqual({ bytes, mime: "image/jpeg" });
  const [, options] = network.request.mock.calls[0];
  const resolved = vi.fn();
  options.lookup!("art.example", {}, resolved);
  expect(resolved).toHaveBeenCalledWith(null, "1.1.1.1", 4);
  expect(Object.keys(options.headers ?? {})).toEqual(["Accept"]);
  expect(network.request).toHaveBeenCalledTimes(1);
});

test("a redirect to a local address fails before a second connection", async () => {
  network.resolve.mockResolvedValueOnce([{ address: "1.1.1.1", family: 4 }])
    .mockResolvedValueOnce([{ address: "::1", family: 6 }]);
  response(302, [], "https://hidden.example/");
  await expect(urlPreview("https://art.example/a")).rejects.toMatchObject({ statusCode: 400 });
  expect(network.request).toHaveBeenCalledTimes(1);
});

test("the download deadline also covers a stalled DNS lookup", async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
  network.resolve.mockReturnValueOnce(new Promise(() => {}));
  try {
    const pending = urlPreview("https://art.example/slow");
    expect(timeout).toHaveBeenCalledWith(12_000);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ statusCode: 502 });
    expect(network.request).not.toHaveBeenCalled();
  } finally {
    timeout.mockRestore();
  }
});

test("counts streamed bytes without Content-Length and rejects HTML and embedded credentials", async () => {
  response(200, [Buffer.alloc(GALLERY_LIMITS.bytes), Buffer.alloc(1)]);
  await expect(urlPreview("https://art.example/large")).rejects.toMatchObject({ statusCode: 413 });
  response(200, [Buffer.from("<html>login</html>")]);
  await expect(urlPreview("https://art.example/page.png")).rejects.toMatchObject({ statusCode: 415 });
  await expect(urlPreview("https://user:password@art.example/a")).rejects.toMatchObject({ statusCode: 400 });
  expect(network.request).toHaveBeenCalledTimes(2);
});
