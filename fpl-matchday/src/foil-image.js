import { photoLayout } from './card-face.js';
import defaultPortrait from './media/card-player-default.webp';
import foilBackground from './media/foil-background.svg?no-inline';

const width = 500;
const height = 700;
const scale = 2.16;

function gradient(context, x0, y0, x1, y1, stops) {
  const paint = context.createLinearGradient(x0, y0, x1, y1);
  stops.forEach(([offset, color]) => paint.addColorStop(offset, color));
  return paint;
}

function rounded(context, x, y, w, h, radius) {
  context.beginPath();
  context.roundRect(x, y, w, h, radius);
}

async function loadImage(source, cors = false) {
  const image = new Image();
  if (cors) image.crossOrigin = 'anonymous';
  image.src = source;
  await image.decode();
  return image;
}

function drawPortrait(context, photo, code, frame) {
  const { left, top, width: size, fade, fixedFade, clip } = photoLayout(code, frame);
  const layer = document.createElement('canvas');
  layer.width = context.canvas.width;
  layer.height = context.canvas.height;
  const portrait = layer.getContext('2d');
  portrait.scale(scale, scale);
  const x = left * 5, y = top * 5, w = size * 5;
  const h = w * photo.naturalHeight / photo.naturalWidth;
  portrait.save();
  if (clip) {
    const path = document.querySelector(`#portrait-${code} path`);
    const { a, b, c, d, e, f } = path.transform.baseVal.consolidate().matrix;
    portrait.translate(x, y);
    portrait.scale(w, h);
    portrait.transform(a, b, c, d, e, f);
    portrait.clip(new Path2D(path.getAttribute('d')));
    portrait.setTransform(scale, 0, 0, scale, 0, 0);
  }
  if (frame === 'tall') portrait.filter = 'brightness(1.1)';
  portrait.drawImage(photo, x, y, w, h);
  portrait.restore();
  const [start, end] = fade.map(value => y + Math.min(h, value * (fixedFade ? 5 : h / 100)));
  portrait.globalCompositeOperation = 'destination-in';
  portrait.fillStyle = gradient(portrait, 0, start, 0, end, [[0, '#000'], [1, '#0000']]);
  portrait.fillRect(0, 0, width, height);
  context.save();
  rounded(context, 3, 3, 494, 694, 22);
  context.clip();
  context.shadowColor = frame === 'square' ? '#0d0618a8' : '#18072599';
  context.shadowBlur = (frame === 'square' ? 8 : 10) * scale;
  context.shadowOffsetY = frame === 'square' ? 6.25 * scale : 0;
  context.drawImage(layer, 0, 0, width, height);
  context.restore();
}

export async function makeFoilImage(face) {
  const picture = face.querySelector('.workbench-picture');
  const { code, framing } = picture.dataset;
  const source = picture.querySelector('img')?.src ?? new URL(defaultPortrait, location.href).href;
  // Rasterize the exact same vector lettering the user previewed. Load
  // the external logo separately so the SVG image stays self-contained.
  const lettering = face.querySelector('.card-lettering').cloneNode(true);
  const mark = lettering.querySelector('image');
  mark.remove();
  const svg = new XMLSerializer().serializeToString(lettering);
  const [photo, logo, background, labels] = await Promise.all([
    loadImage(source, new URL(source).origin !== location.origin).catch(() => loadImage(defaultPortrait)),
    loadImage(mark.getAttribute('href')), loadImage(foilBackground),
    loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`),
  ]);
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  rounded(context, 0, 0, width, height, 25);
  context.clip();
  context.drawImage(background, 0, 0, width, height);
  drawPortrait(context, photo, code, photo.src === new URL(defaultPortrait, location.href).href ? 'default' : framing);
  rounded(context, 3, 3, 494, 694, 22);
  context.fillStyle = gradient(context, 0, 3, 0, 697, [
    [0, '#130a22ef'], [.09, '#130a2299'], [.22, '#130a2200'], [.58, '#130a2200'], [.76, '#10091ed9'], [.84, '#120a1f'],
  ]);
  context.fill();
  context.drawImage(logo, ...['x', 'y', 'width', 'height'].map(key => Number(mark.getAttribute(key))));
  context.drawImage(labels, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG unavailable')), 'image/png');
  });
}
