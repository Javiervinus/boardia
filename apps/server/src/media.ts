import type { AttachmentKind } from '@task-board/core';

export interface Media {
  kind: AttachmentKind;
  mime: string;
}

const ascii = (bytes: Buffer, from: number, to: number) => bytes.toString('latin1', from, to);

/** The server decides the kind from the content. The name only helps with text, where HTML has no signature. */
export function sniff(head: Buffer, name: string): Media {
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'image', mime: 'image/png' };
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: 'image', mime: 'image/jpeg' };
  if (/^GIF8[79]a/.test(ascii(head, 0, 6))) return { kind: 'image', mime: 'image/gif' };
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (/^avi[fs]/.test(brand)) return { kind: 'image', mime: 'image/avif' };
    if (/^(hei|hev|mif1|msf1)/.test(brand)) return { kind: 'image', mime: 'image/heic' };
    if (brand === 'qt  ') return { kind: 'video', mime: 'video/quicktime' };
    if (!/^M4[ABP]/.test(brand)) return { kind: 'video', mime: 'video/mp4' };
  }
  if (head.readUInt32BE(0) === 0x1a45dfa3 && head.includes('webm')) return { kind: 'video', mime: 'video/webm' };
  if (ascii(head, 0, 5) === '%PDF-') return { kind: 'file', mime: 'application/pdf' };

  const text = head.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  const code = text.replace(/^(?:<\?xml[^>]*>|<!--[\s\S]*?-->|<!doctype svg[^>]*>|\s)+/i, '');
  if (/^<svg[\s>]/i.test(code) && !/\.html?$/i.test(name)) return { kind: 'image', mime: 'image/svg+xml' };
  if (/^<(!doctype html|html|head|body)[\s>]/i.test(code) || /\.html?$/i.test(name)) return { kind: 'html', mime: 'text/html' };
  return { kind: 'file', mime: 'application/octet-stream' };
}

type Size = { width: number; height: number };

/** Size as the image is seen. Null when the format does not say it in an easy place. */
export function imageSize(bytes: Buffer, mime: string): Size | null {
  try {
    if (mime === 'image/png') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (mime === 'image/gif') return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
    if (mime === 'image/webp') return webpSize(bytes);
    if (mime === 'image/jpeg') return jpegSize(bytes);
  } catch {
    /* a cut or odd file: it is shown without a reserved size */
  }
  return null;
}

function webpSize(bytes: Buffer): Size | null {
  const format = ascii(bytes, 12, 16);
  if (format === 'VP8X') return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  if (format === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (format !== 'VP8L') return null;
  const bits = bytes.readUInt32LE(21);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

function jpegSize(bytes: Buffer): Size | null {
  let turned = false;
  for (let at = 2; at < bytes.length - 9; ) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0xe1 && ascii(bytes, at + 4, at + 8) === 'Exif') turned = exifTurned(bytes.subarray(at + 10));
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [height, width] = [bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 7)];
      return turned ? { width: height, height: width } : { width, height };
    }
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

/** Phones save the photo lying down and note that it has to be turned. */
function exifTurned(tiff: Buffer): boolean {
  const little = ascii(tiff, 0, 2) === 'II';
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const start = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let i = 0; i < u16(start); i++) {
    const entry = start + 2 + i * 12;
    if (u16(entry) === 0x0112) return u16(entry + 8) >= 5;
  }
  return false;
}
