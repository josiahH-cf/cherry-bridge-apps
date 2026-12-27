// Does a picture really show something? A machine that hides its screen still makes a file.
import { inflateSync } from "node:zlib";
import { readFileSync } from "node:fs";

const MARK = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The colors of a PNG picture, as `(x, y) => [red, green, blue]` from 0 to 255. */
export function decode(bytes) {
  if (!bytes.subarray(0, 8).equals(MARK)) throw new Error("It is no PNG picture.");
  const packed = [];
  let head;
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const kind = bytes.toString("latin1", at + 4, at + 8);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (kind === "IHDR") {
      head = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], color: data[9], interlaced: data[12] };
    }
    if (kind === "IDAT") packed.push(data);
    at += length + 12;
  }
  const channels = { 2: 3, 6: 4 }[head?.color];
  if (!channels || ![8, 16].includes(head.depth) || head.interlaced) throw new Error("This kind of PNG picture can't be read.");
  const size = (channels * head.depth) / 8;
  const line = head.width * size;
  const raw = inflateSync(Buffer.concat(packed));
  const out = Buffer.alloc(line * head.height);
  for (let y = 0; y < head.height; y++) {
    const filter = raw[y * (line + 1)];
    for (let x = 0; x < line; x++) {
      const left = x >= size ? out[y * line + x - size] : 0;
      const up = y ? out[(y - 1) * line + x] : 0;
      const corner = y && x >= size ? out[(y - 1) * line + x - size] : 0;
      const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter];
      out[y * line + x] = raw[y * (line + 1) + 1 + x] + guess;
    }
  }
  const step = head.depth / 8;
  return {
    ...head,
    at: (x, y) => [0, 1, 2].map((c) => out[y * line + x * size + c * step]),
  };
}

function paeth(left, up, corner) {
  const [a, b, c] = [left, up, corner].map((side) => Math.abs(left + up - corner - side));
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

/** How much of the picture has its most common color, and how much is as light as our windows. */
export function measure(file) {
  const picture = decode(readFileSync(file));
  const counts = new Map();
  let all = 0;
  let light = 0;
  for (let y = 0; y < picture.height; y += 3) {
    for (let x = 0; x < picture.width; x += 3) {
      const [r, g, b] = picture.at(x, y);
      counts.set((r << 16) | (g << 8) | b, (counts.get((r << 16) | (g << 8) | b) ?? 0) + 1);
      if (Math.min(r, g, b) > 225) light++;
      all++;
    }
  }
  return { same: Math.max(...counts.values()) / all, light: light / all };
}

/** Throws when nobody could see anything in it, or not the window that has to be there. */
export function mustShow(file, { window }) {
  const { same, light } = measure(file);
  if (same > 0.995) throw new Error("The picture is empty.");
  if (window && light < 0.04) throw new Error("The picture doesn't show the window.");
}
