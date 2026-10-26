import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

// Prepares a card photo for offline OCR. Two steps make a large difference on real cards
// (highlighter marks, small print, phone photos):
//   1. grayscale by luminance, so coloured marks and backgrounds turn light grey, not dark;
//   2. enlarging so small text is ~30 px tall, the size Tesseract reads best.
const TARGET_LONG_SIDE = 2600;
const MAX_SCALE = 2.5;

function decode(buffer, ext) {
  if (ext === 'jpg') return jpeg.decode(buffer, { useTArray: true, maxMemoryUsageInMB: 512 });
  if (ext === 'png') return PNG.sync.read(buffer);
  return null; // WebP: OCR reads the original
}

/** RGBA pixels -> luminance (0-255), one byte per pixel. */
function toGray({ data, width, height }) {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < gray.length; i += 4, p += 1) {
    const alpha = data[i + 3] / 255; // transparent pixels become white
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    gray[p] = Math.round(lum * alpha + 255 * (1 - alpha));
  }
  return gray;
}

/** Bilinear resize of a grayscale image. */
function resize(gray, width, height, newWidth, newHeight) {
  const out = new Uint8Array(newWidth * newHeight);
  const xRatio = (width - 1) / Math.max(newWidth - 1, 1);
  const yRatio = (height - 1) / Math.max(newHeight - 1, 1);
  for (let y = 0; y < newHeight; y += 1) {
    const sy = y * yRatio;
    const y0 = Math.floor(sy);
    const y1 = Math.min(y0 + 1, height - 1);
    const fy = sy - y0;
    for (let x = 0; x < newWidth; x += 1) {
      const sx = x * xRatio;
      const x0 = Math.floor(sx);
      const x1 = Math.min(x0 + 1, width - 1);
      const fx = sx - x0;
      const top = gray[y0 * width + x0] * (1 - fx) + gray[y0 * width + x1] * fx;
      const bottom = gray[y1 * width + x0] * (1 - fx) + gray[y1 * width + x1] * fx;
      out[y * newWidth + x] = Math.round(top * (1 - fy) + bottom * fy);
    }
  }
  return out;
}

/** Encodes an 8-bit grayscale PNG (lossless; light compression keeps it fast). */
function encodeGrayPng(gray, width, height) {
  return PNG.sync.write({ width, height, data: Buffer.from(gray.buffer, gray.byteOffset, gray.length) }, {
    colorType: 0,
    inputColorType: 0,
    inputHasAlpha: false,
    bitDepth: 8,
    deflateLevel: 1,
  });
}

/** Rotates a grayscale image clockwise by 90, 180 or 270 degrees. */
function rotate(gray, width, height, degrees) {
  if (degrees === 180) return { gray: gray.slice().reverse(), width, height };
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // 90° clockwise: (x, y) -> (height-1-y, x); 270°: (x, y) -> (y, width-1-x)
      const target = degrees === 90 ? x * height + (height - 1 - y) : (width - 1 - x) * height + y;
      out[target] = gray[y * width + x];
    }
  }
  return { gray: out, width: height, height: width };
}

/**
 * Decodes, grayscales and enlarges a card photo.
 * @returns {{ gray: Uint8Array, width: number, height: number } | null} null if the format is not supported
 */
export function prepareGray(buffer, ext) {
  let image;
  try {
    image = decode(buffer, ext);
  } catch {
    image = null;
  }
  if (!image) return null;

  const { width, height } = image;
  const scale = Math.min(MAX_SCALE, Math.max(1, TARGET_LONG_SIDE / Math.max(width, height)));
  const newWidth = Math.round(width * scale);
  const newHeight = Math.round(height * scale);
  const gray = toGray(image);
  return { gray: scale > 1 ? resize(gray, width, height, newWidth, newHeight) : gray, width: newWidth, height: newHeight };
}

/** PNG of the prepared image, rotated clockwise by `degrees` (0, 90, 180 or 270). */
export function encodeForOcr({ gray, width, height }, degrees = 0) {
  const turned = degrees ? rotate(gray, width, height, degrees) : { gray, width, height };
  return encodeGrayPng(turned.gray, turned.width, turned.height);
}
