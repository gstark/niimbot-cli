import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { initClient, ImageEncoder } from "@mmote/niimblue-node";
import niimbluelib from "@mmote/niimbluelib";

const { NiimbotNodeBleClient, PageColorType, modelsLibrary = [] } = niimbluelib;

const NIIMBOT_MODEL_PREFIXES = modelsLibrary
  .map((m) => m.model)
  .filter(Boolean)
  .sort((a, b) => b.length - a.length)
  .map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

const NIIMBOT_NAME_RE =
  NIIMBOT_MODEL_PREFIXES.length > 0
    ? new RegExp(`^(?:(?:${NIIMBOT_MODEL_PREFIXES.join("|")})(?:[-_\\s]|$)|niimbot)`, "i")
    : /^(?:D110|D11|D101|B1|B18|B21|B3S|K3|M2|NIIMBOT)/i;

export function isNiimbotDevice(name) {
  return Boolean(name && NIIMBOT_NAME_RE.test(name.trim()));
}

const CONFIG_DIR = path.join(os.homedir(), ".config", "niimbot-cli");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");

const PRINTER_ERRORS = {
  1: "cover open",
  2: "out of labels",
  3: "battery low",
  4: "battery fault",
  5: "cancelled at the printer",
  6: "data error",
  7: "print head overheated",
  8: "label feed error",
  9: "printer busy",
  10: "no print head",
  11: "temperature too low",
  12: "print head loose",
  13: "no ribbon",
  14: "wrong ribbon",
  15: "used ribbon",
  16: "wrong label type",
  22: "communication error",
  23: "printer disconnected",
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  } catch {
    return {};
  }
}

export function saveConfig(updates) {
  const current = loadConfig();
  const next = { ...current, ...updates };
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + "\n", "utf8");
  return { path: CONFIG_PATH, config: next };
}

export async function scanPrinters(timeoutMs = 5000, { all = false } = {}) {
  const devices = await NiimbotNodeBleClient.scan(timeoutMs);
  const seen = new Map();
  for (const d of devices) {
    const name = d.name && d.name !== "unknown" ? d.name : "";
    if (!all && !isNiimbotDevice(name)) continue;
    const key = name || d.address || "unknown";
    if (!seen.has(key)) {
      seen.set(key, {
        name: name || "(unknown)",
        address: d.address || "",
      });
    }
  }
  return [...seen.values()];
}

export async function resolvePrinter(explicitPrinter, { timeoutMs = 5000, quiet = false } = {}) {
  const configured =
    explicitPrinter ||
    process.env.NIIMBOT_PRINTER ||
    process.env.NIIMBLUE_NAME ||
    loadConfig().printer;

  if (configured) {
    return configured;
  }

  if (!quiet) {
    process.stderr.write("No printer configured; scanning for NiiMBOT BLE printers...\n");
  }
  const devices = await scanPrinters(timeoutMs);
  if (devices.length === 0) {
    throw new Error(
      "No NiiMBOT printers found over Bluetooth. Make sure your D110 is powered on and nearby, or pass --printer <name>."
    );
  }
  // Prefer a D110* device if multiple printers are nearby
  const d110 = devices.find((d) => /D110/i.test(d.name));
  const chosen = d110 || devices[0];
  if (!quiet) {
    process.stderr.write(`Found printer: ${chosen.name} (${chosen.address})\n`);
  }
  return chosen.name || chosen.address;
}

export function formatPrinterError(err, printerName) {
  if (typeof err?.reasonId === "number" && PRINTER_ERRORS[err.reasonId]) {
    return `Printer error: ${PRINTER_ERRORS[err.reasonId]}`;
  }
  if (/Device not found/i.test(String(err?.message))) {
    return `Printer "${printerName}" not found over Bluetooth (is it powered on and awake?)`;
  }
  return err?.message || String(err);
}

export async function getPrinterInfo(address, { debug = false } = {}) {
  const client = initClient("ble", address, debug);
  await client.connect();
  try {
    const info = client.getPrinterInfo();
    const meta = client.getModelMetadata?.() || {};
    const taskName = client.getPrintTaskType();
    const proto = client.protocol || client.abstraction;
    let rfid = null;
    try {
      rfid = client.getRfidInfo?.() || (await proto?.rfidInfo?.());
    } catch {
      // Optional
    }
    let heartbeat = null;
    try {
      heartbeat = await proto?.heartbeat?.();
    } catch {
      // Optional
    }
    return { info, meta, taskName, rfid, heartbeat };
  } finally {
    try {
      await client.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }
}

export async function printPngBuffer(address, pngBuffer, options = {}) {
  const {
    copies = 1,
    density = null,
    labelType = null,
    direction: explicitDirection = null,
    debug = false,
  } = options;

  const client = initClient("ble", address, debug);
  await client.connect();

  try {
    const info = client.getPrinterInfo();
    const meta = client.getModelMetadata?.() || {};
    const model = meta.model || "";
    const metaDir = meta.printDirection || "top";
    const taskName = client.getPrintTaskType();

    if (!taskName) {
      throw new Error(`Unsupported printer model (id ${info.modelId})`);
    }

    const proto = client.protocol || client.abstraction;

    // Check heartbeat for cover open / out of labels
    try {
      const hb = await proto.heartbeat();
      if (hb.lidClosed === false) throw new Error("Printer cover is open");
      if (hb.paperInserted === false) throw new Error("No labels loaded in the printer");
      if (hb.ribbonInserted === false) throw new Error("No ribbon loaded in the printer");
    } catch (e) {
      if (/Printer cover|No labels|No ribbon/.test(e.message)) throw e;
    }

    // Detect label type from RFID if not explicitly specified
    let rfidLabelType = null;
    try {
      const rfid = client.getRfidInfo?.() || (await proto.rfidInfo?.());
      if (rfid?.tagPresent && rfid.consumablesType > 0) {
        rfidLabelType = rfid.consumablesType;
      }
    } catch {
      // Optional
    }

    const densityMin = meta.densityMin ?? 1;
    const densityMax = meta.densityMax ?? 5;
    const effectiveDensity = clamp(
      density ?? meta.densityDefault ?? 3,
      densityMin,
      densityMax
    );
    const effectiveLabelType =
      labelType ?? rfidLabelType ?? ((info.labelType ?? 0) > 0 ? info.labelType : 1);

    // Apply the D110_M / D100_M left -> top direction quirk from niimbot-macos-printer-driver
    let direction = explicitDirection || metaDir;
    if (!explicitDirection && /D1(00|10)_?M/i.test(model) && metaDir === "left") {
      direction = "top";
    }

    const encoded = await ImageEncoder.encodeImage(
      sharp(pngBuffer),
      PageColorType?.SingleColor ?? 0,
      direction
    );

    const quantity = Math.max(1, copies);
    const printTask = proto.newPrintTask(taskName, {
      density: effectiveDensity,
      labelType: effectiveLabelType,
      totalPages: quantity,
      pageColor: encoded.pageColor,
      statusPollIntervalMs: 500,
      statusTimeoutMs: 8000,
      pageTimeoutMs: 10000,
    });

    try {
      await printTask.printInit();
      await printTask.printPage(encoded, quantity);
      await printTask.waitForPageFinished();
      await printTask.waitForFinished();
    } finally {
      try {
        await printTask.printEnd();
      } catch {
        // Ignore
      }
    }

    return {
      model: model || address,
      taskName,
      density: effectiveDensity,
      labelType: effectiveLabelType,
      direction,
      copies: quantity,
    };
  } finally {
    try {
      await client.disconnect();
    } catch {
      // Ignore
    }
  }
}
