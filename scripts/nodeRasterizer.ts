import zlib from 'zlib';
import { Resvg } from '@resvg/resvg-js';
import { RenderTier } from '../src/engine/types';
import {
  SHEET_HEIGHT,
  SHEET_WIDTH,
  setHeadlessSvgRasterizer,
} from '../src/engine/renderer';
import { SeededPrng } from '../src/engine/solidGen';

const FIELD_SCAN_ANGLE_DEG = 0.35;

// Precomputed CRC-32 table for minimal lossless PNG encoding (used for FIELD_SCAN pixel edits)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}

function encodeRgbaToPng(width: number, height: number, rgba: Uint8ClampedArray): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // PNG filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const compressed = new Uint8Array(zlib.deflateSync(raw, { level: 6 }));

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressed);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
  let offset = 0;
  for (const part of [sig, ihdrChunk, idatChunk, iendChunk]) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function wrapSvgForFieldScanRotation(svgString: string): string {
  const innerStart = svgString.indexOf('>');
  const innerEnd = svgString.lastIndexOf('</svg>');
  if (innerStart < 0 || innerEnd < 0) return svgString;
  const openTag = svgString.slice(0, innerStart + 1);
  const inner = svgString.slice(innerStart + 1, innerEnd);
  return `${openTag}<rect width="${SHEET_WIDTH}" height="${SHEET_HEIGHT}" fill="#F4F1EA"/><g transform="rotate(${FIELD_SCAN_ANGLE_DEG} ${SHEET_WIDTH / 2} ${SHEET_HEIGHT / 2})">${inner}</g></svg>`;
}

/**
 * Registers deterministic headless SVG rasterization for Node.js CLI scripts & Vitest.
 * Uses @resvg/resvg-js to produce real 1200x900 RGBA ImageData and lossless PNG bytes
 * fed directly into pixelAudit.ts and stripPngMetadata().
 */
export function registerNodeSvgRasterizer(): void {
  setHeadlessSvgRasterizer(
    async (svgString: string, renderTier: RenderTier, scanNoiseSeed: number) => {
      const effectiveSvg =
        renderTier === 'FIELD_SCAN' ? wrapSvgForFieldScanRotation(svgString) : svgString;

      const resvg = new Resvg(effectiveSvg, {
        fitTo: {
          mode: 'width',
          value: SHEET_WIDTH,
        },
        font: {
          loadSystemFonts: true,
          defaultFontFamily: 'DejaVu Sans Mono',
        },
      });
      const rendered = resvg.render();
      const width = rendered.width;
      const height = rendered.height;
      const rgba = new Uint8ClampedArray(rendered.pixels);

      if (renderTier === 'FIELD_SCAN') {
        const prng = new SeededPrng(scanNoiseSeed, 99173);
        const cx = width / 2;
        const cy = height / 2;
        const maxDistSq = cx * cx + cy * cy;

        for (let y = 0; y < height; y++) {
          const dy = y - cy;
          const dySq = dy * dy;
          for (let x = 0; x < width; x++) {
            const dx = x - cx;
            const vignette = 1 - 0.08 * ((dx * dx + dySq) / maxDistSq);
            const grain = (prng.next() - 0.5) * 14;
            const i = (y * width + x) * 4;
            rgba[i] = Math.max(0, Math.min(255, Math.round(rgba[i] * vignette + grain)));
            rgba[i + 1] = Math.max(0, Math.min(255, Math.round(rgba[i + 1] * vignette + grain)));
            rgba[i + 2] = Math.max(0, Math.min(255, Math.round(rgba[i + 2] * vignette + grain)));
            rgba[i + 3] = 255;
          }
        }
        const rawPngBytes = encodeRgbaToPng(width, height, rgba);
        return {
          imageData: { width, height, data: rgba, colorSpace: 'srgb' } as ImageData,
          rawPngBytes,
        };
      }

      const rawPngBytes = new Uint8Array(rendered.asPng());
      return {
        imageData: { width, height, data: rgba, colorSpace: 'srgb' } as ImageData,
        rawPngBytes,
      };
    }
  );
}
