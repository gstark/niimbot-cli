import sharp from "sharp";

const PX_PER_MM = 8; // ~203 dpi

export function parseSize(sizeStr) {
  const m = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)(?:mm)?$/i.exec(String(sizeStr).trim());
  if (!m) {
    throw new Error(`Invalid label size "${sizeStr}". Expected format like "12x40" (width x height in mm).`);
  }
  const widthMm = parseFloat(m[1]);
  const heightMm = parseFloat(m[2]);
  if (widthMm < 6 || heightMm < 6) {
    throw new Error(`Label dimensions must be at least 6mm (got ${widthMm}x${heightMm}mm).`);
  }
  return { widthMm, heightMm };
}

export function mmToLabelPx(widthMm, heightMm) {
  const rawW = Math.round(widthMm * PX_PER_MM);
  const widthPx = Math.max(8, rawW - (rawW % 8)); // printhead width must be divisible by 8
  const heightPx = Math.max(16, Math.round(heightMm * PX_PER_MM));
  return { widthPx, heightPx };
}

function escapeXml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function estimateTextWidthEm(str) {
  let em = 0;
  for (const ch of str) {
    if (ch === " ") em += 0.28;
    else if ("iIl1.,:;|!'`".includes(ch)) em += 0.32;
    else if ("fjt()[]{}-/".includes(ch)) em += 0.38;
    else if ("MW@#%&".includes(ch)) em += 0.85;
    else if (ch >= "A" && ch <= "Z") em += 0.66;
    else em += 0.55;
  }
  return Math.max(0.5, em);
}

/**
 * Partition `words` into exactly `numLines` balanced lines minimizing the widest line
 * (and breaking ties by minimizing variance between line widths).
 */
function balanceWordsIntoLines(words, numLines) {
  const n = words.length;
  if (numLines <= 1 || n <= 1) return [words.join(" ")];
  const k = Math.min(numLines, n);

  // Precompute line width in ems for words[i..j]
  const lineWidth = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    let s = words[i];
    lineWidth[i][i] = estimateTextWidthEm(s);
    for (let j = i + 1; j < n; j++) {
      s += " " + words[j];
      lineWidth[i][j] = estimateTextWidthEm(s);
    }
  }

  const totalEm = lineWidth[0][n - 1];
  const targetEm = totalEm / k;

  // dp[l][i] = min cost to place words[0..i-1] into l lines
  // Cost prioritizes minimizing max line width, with a small penalty for uneven lines.
  const INF = 1e18;
  const dpMax = Array.from({ length: k + 1 }, () => new Float64Array(n + 1).fill(INF));
  const dpVar = Array.from({ length: k + 1 }, () => new Float64Array(n + 1).fill(INF));
  const prev = Array.from({ length: k + 1 }, () => new Int32Array(n + 1).fill(-1));

  dpMax[0][0] = 0;
  dpVar[0][0] = 0;

  for (let l = 1; l <= k; l++) {
    for (let i = l; i <= n; i++) {
      for (let j = l - 1; j < i; j++) {
        if (dpMax[l - 1][j] === INF) continue;
        const w = lineWidth[j][i - 1];
        const candMax = Math.max(dpMax[l - 1][j], w);
        const diff = w - targetEm;
        const candVar = dpVar[l - 1][j] + diff * diff;
        if (
          candMax < dpMax[l][i] - 1e-6 ||
          (Math.abs(candMax - dpMax[l][i]) <= 1e-6 && candVar < dpVar[l][i])
        ) {
          dpMax[l][i] = candMax;
          dpVar[l][i] = candVar;
          prev[l][i] = j;
        }
      }
    }
  }

  const lines = [];
  let idx = n;
  for (let l = k; l >= 1; l--) {
    const start = prev[l][idx];
    lines.push(words.slice(start, idx).join(" "));
    idx = start;
  }
  return lines.reverse();
}

/**
 * Automatically wrap a single-line paragraph into the number of balanced lines
 * that yields the largest readable font size for the label's inner box.
 */
export function autoWrapText(text, innerW, innerH, { lineHeightRatio = 1.15, maxLines = 4 } = {}) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return [text.trim()];

  const upperLines = Math.min(maxLines, words.length);
  let bestLines = [words.join(" ")];
  let bestScore = -1;

  for (let k = 1; k <= upperLines; k++) {
    const candidate = balanceWordsIntoLines(words, k);
    const maxEm = Math.max(...candidate.map(estimateTextWidthEm));
    const byWidth = innerW / maxEm;
    const byHeight = innerH / (k * lineHeightRatio);
    const fontSize = Math.min(byWidth, byHeight);
    // Slight preference for fewer lines so short phrases stay on 1 line unless wrapping clearly helps
    const score = fontSize * Math.pow(0.92, k - 1);
    if (score > bestScore) {
      bestScore = score;
      bestLines = candidate;
    }
  }

  return bestLines;
}

/**
 * Render text to a 1-bit PNG buffer sized for the thermal printhead (widthPx x heightPx).
 *
 * By default on tape printers like the D110 (12mm x 40mm), text is laid out horizontally
 * along the 40mm length (320px x 96px) and then rotated 90° clockwise to match the 12mm
 * printhead (96px x 320px). Pass `vertical: true` (or `rotate: 0`) to keep upright on
 * the printhead axis.
 */
export async function renderTextLabel(text, options = {}) {
  const {
    widthMm = 12,
    heightMm = 40,
    font = "Helvetica, Arial, sans-serif",
    fontSize = null,
    bold = false,
    align = "center",
    margin = 12,
    vertical = false,
    rotate = null,
    invert = false,
    threshold = 153,
    wrap = true,
    maxLines = 4,
  } = options;

  const { widthPx, heightPx } = mmToLabelPx(widthMm, heightMm);

  // Determine rotation from layout canvas -> printhead bitmap
  // Default: rotate 90° when height > width (landscape text along tape length) unless --vertical
  const rotationDeg = rotate !== null ? ((rotate % 360) + 360) % 360 : (!vertical && heightPx > widthPx ? 90 : 0);
  const swapped = rotationDeg === 90 || rotationDeg === 270;

  const canvasW = swapped ? heightPx : widthPx;
  const canvasH = swapped ? widthPx : heightPx;

  const innerW = Math.max(8, canvasW - margin * 2);
  const innerH = Math.max(8, canvasH - margin * 2);

  const lineHeightRatio = 1.15;
  const normalizedText = String(text).replace(/\r\n/g, "\n");
  const hasExplicitNewlines = normalizedText.includes("\n");
  const lines =
    hasExplicitNewlines || !wrap || fontSize !== null
      ? normalizedText.split("\n")
      : autoWrapText(normalizedText, innerW, innerH, { lineHeightRatio, maxLines });

  const weight = bold ? "700" : "400";
  const fg = invert ? "#ffffff" : "#000000";
  const bg = invert ? "#000000" : "#ffffff";

  // Pick a font size: either user-specified or auto-fitted to the inner box
  let effectiveFontSize;
  if (fontSize !== null) {
    effectiveFontSize = fontSize;
  } else {
    const maxEm = Math.max(1, ...lines.map(estimateTextWidthEm));
    const byHeight = innerH / (lines.length * lineHeightRatio);
    const byWidth = innerW / maxEm;
    effectiveFontSize = Math.max(10, Math.floor(Math.min(byHeight, byWidth)));
  }

  const lineStep = effectiveFontSize * lineHeightRatio;
  const totalTextH = lines.length * lineStep;

  // Render at 2x oversampling into an SVG, then fit into inner box so long glyphs never clip
  const scale = 2;
  const maxEm = Math.max(1, ...lines.map(estimateTextWidthEm));
  const svgW = Math.max(innerW * scale, Math.ceil(effectiveFontSize * scale * maxEm * 1.4));
  const svgH = Math.max(innerH * scale, Math.ceil(totalTextH * scale + effectiveFontSize * scale * 0.8));

  let textAnchor = "middle";
  let xPos = svgW / 2;
  if (align === "left") {
    textAnchor = "start";
    xPos = 0;
  } else if (align === "right") {
    textAnchor = "end";
    xPos = svgW;
  }

  const startY = (svgH - totalTextH * scale) / 2 + effectiveFontSize * scale * 0.82;
  const tspans = lines
    .map((line, idx) => {
      const y = startY + idx * lineStep * scale;
      return `<text x="${xPos}" y="${y.toFixed(1)}" text-anchor="${textAnchor}" font-family="${escapeXml(font)}" font-size="${(effectiveFontSize * scale).toFixed(1)}" font-weight="${weight}" fill="${fg}">${escapeXml(line || " ")}</text>`;
    })
    .join("\n  ");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}">
  <rect width="100%" height="100%" fill="${bg}"/>
  ${tspans}
</svg>`;

  // Render SVG -> trim whitespace around text -> fit inside innerW x innerH -> pad to canvasW x canvasH
  const trimmed = await sharp(Buffer.from(svg))
    .flatten({ background: bg })
    .trim({ background: bg, threshold: 10 })
    .toBuffer({ resolveWithObject: true });

  const fitPosition =
    align === "left" ? "west" : align === "right" ? "east" : "center";

  // Preserve natural font aspect ratio: fit inside innerW x innerH (or natural size if fontSize is explicit)
  const naturalW = Math.max(1, Math.round(trimmed.info.width / scale));
  const naturalH = Math.max(1, Math.round(trimmed.info.height / scale));
  const boxW = fontSize !== null ? Math.min(innerW, naturalW) : innerW;
  const boxH = fontSize !== null ? Math.min(innerH, naturalH) : innerH;

  // Step 1: resize text proportionally to fit inside boxW x boxH
  const fittedText = await sharp(trimmed.data)
    .resize(boxW, boxH, {
      fit: "inside",
      withoutEnlargement: false,
      background: bg,
    })
    .toBuffer();

  // Step 2: place proportionally-sized text onto the exact innerW x innerH area, then add margin to get canvasW x canvasH
  const canvasBuf = await sharp(fittedText)
    .resize(innerW, innerH, {
      fit: "contain",
      position: fitPosition,
      background: bg,
    })
    .toBuffer();

  const paddedBuf = await sharp(canvasBuf)
    .extend({
      top: margin,
      bottom: margin,
      left: margin,
      right: margin,
      background: bg,
    })
    .toBuffer();

  // Step 3: rotate from layout canvas (e.g. 320x96) to thermal printhead bitmap (96x320) and threshold to 1-bit
  let finalPipeline = sharp(paddedBuf);
  if (rotationDeg !== 0) {
    finalPipeline = finalPipeline.rotate(rotationDeg);
  }

  const pngBuffer = await finalPipeline
    .toColorspace("b-w")
    .threshold(threshold)
    .png()
    .toBuffer();

  return {
    buffer: pngBuffer,
    widthPx,
    heightPx,
    widthMm,
    heightMm,
    rotationDeg,
    lines,
  };
}
