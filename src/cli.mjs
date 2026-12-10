#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseSize, renderTextLabel } from "./render.mjs";
import {
  formatPrinterError,
  getPrinterInfo,
  loadConfig,
  printPngBuffer,
  resolvePrinter,
  saveConfig,
  scanPrinters,
} from "./printer.mjs";

const PKG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
const VERSION = JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version;

const HELP = `niimbot - Simple CLI to print text labels on a NiiMBOT D110 over Bluetooth

Usage:
  niimbot "Hello World" [options]         Print text directly (default command)
  niimbot print "Hello World" [options]   Print text label
  echo "Line 1\\nLine 2" | niimbot -       Read label text from stdin
  niimbot scan [--timeout 5000] [--all]   Scan for nearby NiiMBOT BLE printers
  niimbot info [--printer <name>]         Show printer status, battery, and label roll
  niimbot config --printer <name>         Save default printer name

Print options:
  -p, --printer <name>     BLE printer name or address (or set NIIMBOT_PRINTER)
  -s, --size <WxH>         Label size in mm (default: 12x40 for D110)
  -c, --copies <n>         Number of copies to print (default: 1)
  -d, --density <1-5>      Thermal print density (default: printer default)
      --label-type <n>     Label type: 1=gaps, 2=black mark, 3=continuous, 5=transparent
      --font <family>      Font family (default: "Helvetica, Arial, sans-serif")
      --font-size <px>     Fixed font size in px (default: auto-fit)
  -b, --bold               Use bold text
      --align <pos>        Text alignment: left | center | right (default: center)
      --margin <px>        Margin in pixels (default: 12)
      --no-wrap            Keep single-line input on one line instead of auto-wrapping
      --max-lines <n>      Maximum lines when auto-wrapping (default: 4)
      --vertical           Print upright along the 12mm width instead of along the length
      --rotate <deg>       Explicit rotation in degrees (0, 90, 180, 270)
      --invert             White text on black background
      --direction <dir>    Override print direction (top | left)
      --preview <path>     Save rendered 1-bit PNG to file
      --dry-run            Render label without connecting to the printer
      --debug              Enable verbose BLE/protocol logging
  -h, --help               Show this help
  -v, --version            Show version
`;

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").replace(/\n$/, "");
}

function intOpt(val, name) {
  if (val === undefined) return null;
  const n = parseInt(val, 10);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid integer for --${name}: "${val}"`);
  }
  return n;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      printer: { type: "string", short: "p" },
      size: { type: "string", short: "s", default: "12x40" },
      copies: { type: "string", short: "c", default: "1" },
      density: { type: "string", short: "d" },
      "label-type": { type: "string" },
      font: { type: "string", default: "Helvetica, Arial, sans-serif" },
      "font-size": { type: "string" },
      bold: { type: "boolean", short: "b", default: false },
      align: { type: "string", default: "center" },
      margin: { type: "string", default: "12" },
      "no-wrap": { type: "boolean", default: false },
      "max-lines": { type: "string", default: "4" },
      vertical: { type: "boolean", default: false },
      rotate: { type: "string" },
      invert: { type: "boolean", default: false },
      direction: { type: "string" },
      preview: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      timeout: { type: "string", default: "5000" },
      all: { type: "boolean", default: false },
      debug: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });

  if (values.help) {
    process.stdout.write(HELP);
    return;
  }

  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const sub = positionals[0];

  // --- scan ---
  if (sub === "scan") {
    const timeoutMs = intOpt(values.timeout, "timeout") ?? 5000;
    const label = values.all ? "all BLE devices" : "NiiMBOT BLE printers";
    process.stderr.write(`Scanning for ${label} (${timeoutMs}ms)...\n`);
    const devices = await scanPrinters(timeoutMs, { all: values.all });
    if (devices.length === 0) {
      process.stderr.write("No NiiMBOT printers found.\n");
      process.exit(1);
    }
    for (const d of devices) {
      process.stdout.write(d.address ? `${d.name}\t${d.address}\n` : `${d.name}\n`);
    }
    process.exit(0);
  }

  // --- config ---
  if (sub === "config") {
    if (values.printer) {
      const { path: cfgPath, config } = saveConfig({ printer: values.printer });
      process.stdout.write(`Saved default printer "${config.printer}" to ${cfgPath}\n`);
      return;
    }
    const current = loadConfig();
    process.stdout.write(JSON.stringify(current, null, 2) + "\n");
    return;
  }

  // --- info ---
  if (sub === "info") {
    const printer = await resolvePrinter(values.printer, {
      timeoutMs: intOpt(values.timeout, "timeout") ?? 5000,
    });
    try {
      const { info, meta, taskName, rfid, heartbeat } = await getPrinterInfo(printer, {
        debug: values.debug,
      });
      const lines = [
        `Printer:    ${printer}`,
        `Model:      ${meta.model || `id ${info.modelId}`}`,
        `Serial:     ${info.serial || "unknown"}`,
        `Firmware:   ${info.softwareVersion || "unknown"}`,
        `Print Task: ${taskName || "unknown"}`,
        `Direction:  ${meta.printDirection || "unknown"}`,
      ];
      if (typeof info.charge === "number") {
        lines.push(`Battery:    ${Math.min(100, info.charge * 25)}%`);
      }
      if (rfid?.tagPresent) {
        const left = rfid.allPaper > 0 ? `${rfid.allPaper - rfid.usedPaper}/${rfid.allPaper}` : "unknown";
        lines.push(`Labels:     ${left} remaining (type ${rfid.consumablesType})`);
      }
      if (heartbeat) {
        lines.push(
          `Status:     lid=${heartbeat.lidClosed ? "closed" : "OPEN"}, paper=${heartbeat.paperInserted ? "loaded" : "EMPTY"}`
        );
      }
      process.stdout.write(lines.join("\n") + "\n");
      process.exit(0);
    } catch (err) {
      process.stderr.write(`Error: ${formatPrinterError(err, printer)}\n`);
      process.exit(1);
    }
  }

  // --- print (default command) ---
  const textArgs = sub === "print" ? positionals.slice(1) : positionals;
  let text = "";
  if (textArgs.length === 1 && textArgs[0] === "-") {
    text = await readStdin();
  } else if (textArgs.length > 0) {
    // Allow literal \n in CLI arguments for multi-line labels
    text = textArgs.join(" ").replace(/\\n/g, "\n");
  } else if (!process.stdin.isTTY) {
    text = await readStdin();
  } else {
    process.stdout.write(HELP);
    process.exit(1);
  }

  if (!text.trim()) {
    throw new Error("Label text cannot be empty.");
  }

  const { widthMm, heightMm } = parseSize(values.size);
  const copies = Math.max(1, intOpt(values.copies, "copies") ?? 1);
  const density = intOpt(values.density, "density");
  const labelType = intOpt(values["label-type"], "label-type");
  const fontSize = intOpt(values["font-size"], "font-size");
  const margin = intOpt(values.margin, "margin") ?? 12;
  const maxLines = Math.max(1, intOpt(values["max-lines"], "max-lines") ?? 4);
  const rotate = intOpt(values.rotate, "rotate");

  if (!["left", "center", "right"].includes(values.align)) {
    throw new Error(`Invalid --align "${values.align}". Use left, center, or right.`);
  }

  const rendered = await renderTextLabel(text, {
    widthMm,
    heightMm,
    font: values.font,
    fontSize,
    bold: values.bold,
    align: values.align,
    margin,
    vertical: values.vertical,
    rotate,
    invert: values.invert,
    wrap: !values["no-wrap"],
    maxLines,
  });

  if (values.preview) {
    const outPath = path.resolve(values.preview);
    fs.writeFileSync(outPath, rendered.buffer);
    process.stderr.write(
      `Saved preview (${rendered.widthPx}x${rendered.heightPx}px, ${widthMm}x${heightMm}mm) to ${outPath}\n`
    );
  }

  if (values["dry-run"]) {
    process.stdout.write(
      `Dry run: rendered ${widthMm}x${heightMm}mm (${rendered.widthPx}x${rendered.heightPx}px, rotated ${rendered.rotationDeg}°, ${rendered.lines.length} line(s)) — not sent to printer.\n`
    );
    for (const line of rendered.lines) {
      process.stdout.write(`  | ${line}\n`);
    }
    return;
  }

  const printer = await resolvePrinter(values.printer, {
    timeoutMs: intOpt(values.timeout, "timeout") ?? 5000,
  });

  try {
    const result = await printPngBuffer(printer, rendered.buffer, {
      copies,
      density,
      labelType,
      direction: values.direction || null,
      debug: values.debug,
    });
    process.stdout.write(
      `Printed ${result.copies} label(s) (${widthMm}x${heightMm}mm, density ${result.density}) on ${result.model}.\n`
    );
    process.exit(0);
  } catch (err) {
    process.stderr.write(`Error: ${formatPrinterError(err, printer)}\n`);
    process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err.message || err}\n`);
  process.exit(1);
});
