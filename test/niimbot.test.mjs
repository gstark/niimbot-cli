import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { ImageEncoder } from "@mmote/niimblue-node";
import niimbluelib from "@mmote/niimbluelib";
import { autoWrapText, mmToLabelPx, parseSize, renderTextLabel } from "../src/render.mjs";
import { isNiimbotDevice } from "../src/printer.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "src", "cli.mjs");

test("parseSize and mmToLabelPx", () => {
  assert.deepEqual(parseSize("12x40"), { widthMm: 12, heightMm: 40 });
  assert.deepEqual(parseSize("15x30mm"), { widthMm: 15, heightMm: 30 });
  assert.deepEqual(mmToLabelPx(12, 40), { widthPx: 96, heightPx: 320 });
  assert.throws(() => parseSize("invalid"), /Invalid label size/);
});

test("autoWrapText keeps short labels on one line and wraps long labels cleanly", () => {
  assert.deepEqual(autoWrapText("Hello World", 296, 72), ["Hello World"]);
  const wrapped = autoWrapText("5V Buck Converter 3A DC-DC 5-30V to 5V Fixed Output", 296, 72);
  assert.equal(wrapped.length, 2);
  assert.deepEqual(wrapped, ["5V Buck Converter 3A DC-DC", "5-30V to 5V Fixed Output"]);
});

test("renderTextLabel produces exact printhead dimensions and encodes cleanly", async () => {
  const rendered = await renderTextLabel("Hello World", { widthMm: 12, heightMm: 40 });
  const meta = await sharp(rendered.buffer).metadata();
  assert.equal(meta.width, 96);
  assert.equal(meta.height, 320);

  const encoded = await ImageEncoder.encodeImage(
    sharp(rendered.buffer),
    niimbluelib.PageColorType.SingleColor,
    "top"
  );
  assert.equal(encoded.cols, 96);
  assert.equal(encoded.rows, 320);
});

test("isNiimbotDevice matches NiiMBOT printers and filters out unrelated BLE devices", () => {
  for (const name of ["D110_M-I827162693", "D110-123456", "D11-ABCDEF", "B21_PRO-999", "B1-1234", "NIIMBOT-Test"]) {
    assert.equal(isNiimbotDevice(name), true, `expected ${name} to match`);
  }
  for (const name of ["B8D8F8BE6BFC", '43" Crystal UHD', "Govee_H16C0_B915", "FB7916", "gPhone", "unknown", ""]) {
    assert.equal(isNiimbotDevice(name), false, `expected ${name} not to match`);
  }
});

test("CLI --version and --dry-run", () => {
  const ver = execFileSync(process.execPath, [CLI, "--version"], { encoding: "utf8" }).trim();
  assert.match(ver, /^\d+\.\d+\.\d+$/);

  const out = execFileSync(
    process.execPath,
    [CLI, "5V Buck Converter 3A DC-DC 5-30V to 5V Fixed Output", "--dry-run"],
    { encoding: "utf8" }
  );
  assert.match(out, /96x320px/);
  assert.match(out, /2 line\(s\)/);
  assert.match(out, /5V Buck Converter 3A DC-DC/);
  assert.match(out, /5-30V to 5V Fixed Output/);
});
