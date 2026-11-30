// Rebuild the browser and home-screen icons from the current brand logo.
import sharp from 'sharp';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const directory = new URL('../assets/img/', import.meta.url);
const { data, info } = await sharp(fileURLToPath(new URL('logo.png', directory))).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
let left = info.width, top = info.height, right = -1, bottom = -1;
for (let y = 0; y < info.height; y++) {
  for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * info.channels + info.channels - 1] <= 10) continue;
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
}
if (right < left) throw new Error('The logo is fully transparent');
const logo = await sharp(data, { raw: info }).extract({ left, top, width: right - left + 1, height: bottom - top + 1 }).png().toBuffer();
// The artwork is white "EV" letters behind near-black smoke. On the near-black brand the smoke would vanish, so the
// shades are stretched: the darkest ink becomes smoke grey, white stays white, and anti-aliased edges fall between.
const SMOKE = 0x8c;
const ink = await sharp(logo).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const lum = i => 0.2126 * ink.data[i] + 0.7152 * ink.data[i + 1] + 0.0722 * ink.data[i + 2];
let darkest = 255;
for (let i = 0; i < ink.data.length; i += 4) if (ink.data[i + 3] > 200) darkest = Math.min(darkest, lum(i));
const shaded = Buffer.from(ink.data);
for (let i = 0; i < ink.data.length; i += 4) {
  const grey = Math.round(SMOKE + (255 - SMOKE) * Math.max(0, lum(i) - darkest) / (255 - darkest));
  shaded[i] = shaded[i + 1] = shaded[i + 2] = grey;
}
const light = await sharp(shaded, { raw: ink.info }).png().toBuffer();
// Tab icons are tiny, so they zoom to a square around the white letters and let the smoke tips run off the edge.
let lx = ink.info.width, ly = ink.info.height, rx = -1, ry = -1;
for (let i = 0; i < shaded.length; i += 4) {
  if (shaded[i + 3] <= 200 || shaded[i] <= 235) continue;
  const x = (i / 4) % ink.info.width, y = Math.floor(i / 4 / ink.info.width);
  lx = Math.min(lx, x); ly = Math.min(ly, y); rx = Math.max(rx, x); ry = Math.max(ry, y);
}
const side = Math.min(Math.max(rx - lx, ry - ly) + 1, ink.info.width, ink.info.height);
const clamp = (start, limit) => Math.max(0, Math.min(start, limit - side));
const letters = await sharp(light).extract({
  left: clamp(Math.round((lx + rx + 1 - side) / 2), ink.info.width),
  top: clamp(Math.round((ly + ry + 1 - side) / 2), ink.info.height),
  width: side, height: side,
}).png().toBuffer();
// Thin ink edge under the mark, so the white letters still read on a light browser tab.
const outline = async (mark, radius) => {
  const { data, info } = await sharp(mark).raw().toBuffer({ resolveWithObject: true });
  const edge = Buffer.alloc(data.length);
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      let alpha = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx, ny = y + dy;
          if (dx * dx + dy * dy > radius * radius || nx < 0 || ny < 0 || nx >= info.width || ny >= info.height) continue;
          alpha = Math.max(alpha, data[(ny * info.width + nx) * 4 + 3]);
        }
      }
      edge.set([0x0d, 0x0c, 0x0f, alpha], (y * info.width + x) * 4);
    }
  }
  return sharp(edge, { raw: info }).composite([{ input: mark }]).png().toBuffer();
};
// Home-screen icons sit on an ink tile, since iOS fills transparency with black. Tab icons are transparent and outlined.
const tile = async (size, pad, transparent = false) => {
  const radius = Math.max(1, Math.round(size / 32));
  const padding = transparent ? radius * 2 : Math.max(1, Math.round(size * pad));
  let mark = await sharp(transparent ? letters : light).resize(size - padding * 2, size - padding * 2, { fit: 'contain', background: '#00000000' }).ensureAlpha().png().toBuffer();
  // The letters reach the crop edge, so the outline gets its own margin.
  if (transparent) mark = await outline(await sharp(mark).extend({ top: radius, bottom: radius, left: radius, right: radius, background: '#00000000' }).png().toBuffer(), radius);
  const background = transparent ? '#00000000' : '#0d0c0f';
  return sharp({ create: { width: size, height: size, channels: 4, background } }).composite([{ input: mark }]).png().toBuffer();
};

const sizes = [16, 32, 48, 64, 128, 256];
// Tight padding for tabs; home-screen icons get more, since iOS rounds the corners.
const frames = await Promise.all(sizes.map(size => tile(size, 0.06, true)));
const header = Buffer.alloc(6 + sizes.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
for (let i = 0; i < sizes.length; i++) {
  const entry = 6 + i * 16;
  header[entry] = header[entry + 1] = sizes[i] === 256 ? 0 : sizes[i];
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(frames[i].length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += frames[i].length;
}
const favicon = Buffer.concat([header, ...frames]);
await writeFile(new URL('favicon.ico', directory), favicon);
await writeFile(new URL('apple-touch-icon.png', directory), await tile(180, 0.14));
// Nav (drawn ~42px wide) and emails (72px) get the cropped mark at full source resolution: sharp on 3x screens.
await sharp(light).webp({ quality: 90, alphaQuality: 90 }).toFile(fileURLToPath(new URL('logo-nav.webp', directory)));
await writeFile(new URL('logo-email.png', directory), await sharp(light).png({ palette: true, colours: 64, compressionLevel: 9 }).toBuffer());

// A content version makes browsers (and mail image proxies, which cache by URL) request the new artwork after a logo update.
const version = createHash('sha256').update(favicon).digest('hex').slice(0, 12);
const root = new URL('../', import.meta.url);
const pages = (await readdir(root)).filter(f => f.endsWith('.html')).map(f => new URL(f, root));
for (const file of [...pages, new URL('server/emails/brand.js', root)]) {
  const html = await readFile(file, 'utf8');
  const updated = html.replace(/assets\/img\/(favicon\.ico|apple-touch-icon\.png|logo-nav\.webp|logo-email\.png)(?:\?v=[a-f0-9]+)?(?=["'])/g,
    (_, name) => `assets/img/${name}?v=${version}`);
  if (updated !== html) await writeFile(file, updated);
}
