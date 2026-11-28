import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  AnsiStreamParser,
  WebSocketTransport,
  nutsTildeToAnsi,
  parseAnsiSegments,
} from "../web/nuts-crt.js";

test("CRT terminal converts NUTS tilde color codes to ANSI and parses SGR segments", () => {
  const ansi = nutsTildeToAnsi("~OL~FRAlert:~RS ~FGok~RS");
  assert.equal(ansi, "\x1b[1m\x1b[31mAlert:\x1b[0m \x1b[32mok\x1b[0m");

  const segments = parseAnsiSegments("~OL~FT[rccn]~RS hello");
  assert.equal(segments.length, 2);
  assert.equal(segments[0].text, "[rccn]");
  assert.deepEqual(segments[0].classes, ["ansi-bold", "fg-cyan"]);
  assert.equal(segments[1].text, " hello");
  assert.deepEqual(segments[1].classes, []);

  assert.equal(typeof WebSocketTransport, "function");
});

test("AnsiStreamParser yields identical output regardless of chunk boundary splits", () => {
  const banner = readFileSync(new URL("../nuts-wasm/banners/CYBERIA.ans", import.meta.url), "utf8");
  const fullText = parseAnsiSegments(banner).map((s) => s.text).join("");

  for (const chunkSize of [1, 3, 7, 19]) {
    const parser = new AnsiStreamParser();
    let streamed = "";
    for (let i = 0; i < banner.length; i += chunkSize) {
      const { segments } = parser.push(banner.slice(i, i + chunkSize));
      for (const seg of segments) streamed += seg.text;
    }
    assert.equal(streamed, fullText, `mismatch for chunkSize=${chunkSize}`);
    assert.ok(!streamed.includes("\x1b"), `raw ESC leaked for chunkSize=${chunkSize}`);
    assert.ok(!/\[[0-9;]+m/.test(streamed), `raw SGR leaked for chunkSize=${chunkSize}`);
  }
});
