import type { NextFunction, Request, Response } from "express";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Answers below this fit in the first round trip anyway, so small frequent ones skip the work. */
const MIN_LENGTH = 8 * 1024;

// Quality 5 takes about as long as gzip here and is a third smaller. The default, 11, takes seconds.
const compress = {
  br: (text: string) => brotliAsync(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
  gzip: (text: string) => gzipAsync(text),
};

/**
 * Compresses large JSON answers when the browser accepts it: Brotli over HTTPS, gzip where only that
 * is offered (browsers leave Brotli out on plain HTTP). The work runs off the main thread, and an
 * answer the browser already holds is a 304 without it.
 */
export function compressJson(req: Request, res: Response, next: NextFunction): void {
  res.json = body => {
    const text = JSON.stringify(body) as string | undefined;
    if (!res.get("Content-Type")) res.type("json");
    if (text === undefined || text.length < MIN_LENGTH) return res.send(text);

    res.vary("Accept-Encoding");
    // The tag names the content, whichever encoding carries it.
    const etag = req.app.get("etag fn") as ((body: string, encoding: BufferEncoding) => string) | undefined;
    if (etag && !res.get("ETag")) res.set("ETag", etag(text, "utf8"));
    const encoding = req.acceptsEncodings("br") || req.acceptsEncodings("gzip");
    if (req.fresh || (encoding !== "br" && encoding !== "gzip")) return res.send(text);

    compress[encoding](text).then(compressed => {
      res.set("Content-Encoding", encoding);
      res.send(compressed);
    }).catch(next);
    return res;
  };
  next();
}
