import crestIndex from './media/club-crests.json';
import foilBackground from './media/foil-background.svg?no-inline';

const width = 500;
const height = 700;
const scale = 2.16;
const pink = '#ffbad7';
const rose = '#fc487d';
const ink = '#fbf8ff';
const albumDark = '#120a1f';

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

async function loadPortrait(sources) {
  for (const source of new Set(sources)) {
    try {
      return await loadImage(source, new URL(source, location.href).origin !== location.origin);
    } catch { /* Use the next portrait that can be drawn to canvas. */ }
  }
  throw new Error('Portrait unavailable');
}

function drawPortrait(context, photo, framing) {
  const layer = document.createElement('canvas');
  layer.width = context.canvas.width;
  layer.height = context.canvas.height;
  const portrait = layer.getContext('2d');
  portrait.scale(scale, scale);
  const ratio = Math.min(480 / photo.naturalWidth, 511 / photo.naturalHeight);
  const w = photo.naturalWidth * ratio;
  const h = photo.naturalHeight * ratio;
  const x = (width - w) / 2 + (framing?.x ?? 0) * 5;
  const y = 574 - h + (framing?.y ?? 0) * 5;
  portrait.drawImage(photo, x, y, w, h);
  portrait.globalCompositeOperation = 'destination-in';
  portrait.fillStyle = gradient(portrait, 0, y, 0, y + h, [[.8, '#000'], [1, '#0000']]);
  portrait.fillRect(0, 0, width, height);
  context.save();
  context.shadowColor = '#0d0618a8';
  context.shadowBlur = 8 * scale;
  context.shadowOffsetY = 6.25 * scale;
  context.drawImage(layer, 0, 0, width, height);
  context.restore();
}

function drawCrest(context, sprite, team, x, centerY) {
  const index = crestIndex.codes.indexOf(team?.code);
  if (index < 0) return x;
  const w = sprite.naturalWidth / crestIndex.columns;
  const h = sprite.naturalHeight / crestIndex.rows;
  context.drawImage(sprite, (index % crestIndex.columns) * w, Math.floor(index / crestIndex.columns) * h,
    w, h, x, centerY - 13.5, 27, 27);
  return x + 32.25;
}

function drawLabels(context, { name, firstName, match, event, date, albumImage, redrawAlbumName }, logo, sprite) {
  const left = 30.5;
  const right = width - left;
  context.textBaseline = 'middle';
  if (!albumImage) {
    context.fillStyle = ink;
    context.drawImage(logo, left, 26.6, 38, 38);
    context.font = '850 20.75px Montserrat, sans-serif';
    context.fillText('Chosen 1', left + 45.25, 45.6);
  }
  if (event) {
    context.fillStyle = gradient(context, right - 80, 30, right, 60, [[0, pink], [.62, '#fcf5ff'], [1, rose]]);
    rounded(context, right - 80, 31.75, 80, 27.7, 9);
    context.fill();
    context.fillStyle = '#1b0c2a';
    context.font = '900 20.75px Montserrat, sans-serif';
    context.textAlign = 'center';
    context.fillText(`GW${event}`, right - 40, 45.6, 72);
    context.textAlign = 'start';
  }
  if (!albumImage || redrawAlbumName) {
    const nameSize = Math.max(24, Math.min(640 / ([...name].length || 1), 60));
    const nameBottom = 604;
    context.fillStyle = ink;
    context.font = `900 ${nameSize}px Montserrat, sans-serif`;
    context.fillText(name, left, nameBottom - nameSize / 2, right - left);
    if (firstName) {
      context.fillStyle = pink;
      context.font = '750 23px Montserrat, sans-serif';
      context.fillText(firstName, left, nameBottom - nameSize - 12, right - left);
    }
  }
  if (albumImage) {
    if (!event) return;
    context.fillStyle = albumDark;
    context.fillRect(left, 627, right - left, 35);
  } else {
    context.fillStyle = gradient(context, left, 0, right, 0, [[0, '#ffbad7a0'], [.5, '#ffffff65'], [1, '#fc487da0']]);
    context.fillRect(left, 627, right - left, .9);
  }
  const centerY = 648.7;
  let x = left;
  for (const [index, team] of match.entries()) {
    if (index) {
      context.fillStyle = pink;
      context.font = '750 11.8px Montserrat, sans-serif';
      context.fillText('vs', x, centerY);
      x += context.measureText('vs').width + 5.25;
    }
    x = drawCrest(context, sprite, team, x, centerY);
    context.fillStyle = ink;
    context.font = '750 14.75px Montserrat, sans-serif';
    context.fillText(team?.short ?? '', x, centerY);
    x += context.measureText(team?.short ?? '').width + 5.25;
  }
  context.fillStyle = '#efe5fa';
  context.textAlign = 'right';
  context.fillText(date, right, centerY);
}

export async function makeFoilImage(card, portraitSources, logoSource, sprite) {
  const { albumImage, redrawAlbumName } = card;
  const [photo, logo, background] = await Promise.all([
    albumImage ? loadImage(albumImage) : loadPortrait(portraitSources),
    albumImage ? null : loadImage(logoSource), albumImage ? null : loadImage(foilBackground), sprite.decode(),
    document.fonts.load('900 60px Montserrat', `${card.name} ${card.firstName} Chosen 1 GW`),
  ]);
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  rounded(context, 0, 0, width, height, 25);
  context.clip();
  if (albumImage) {
    context.drawImage(photo, 0, 0, width, height);
    if (redrawAlbumName) {
      const top = height * .67;
      const bottom = height * .892;
      const inset = width * .026;
      context.fillStyle = gradient(context, 0, top, 0, bottom, [
        [0, '#120a1f00'], [.2, '#120a1f55'], [.29, '#120a1fc0'], [.35, albumDark],
      ]);
      context.fillRect(inset, top, width - 2 * inset, bottom - top);
    }
  } else {
    context.drawImage(background, 0, 0, width, height);
    drawPortrait(context, photo, card.framing);
    rounded(context, 3, 3, 494, 694, 22);
    context.fillStyle = gradient(context, 0, 3, 0, 697, [
      [0, '#130a22ef'], [.09, '#130a2299'], [.22, '#130a2200'], [.6, '#130a2200'], [.77, '#10091eb8'], [.88, '#140c20'],
    ]);
    context.fill();
  }
  drawLabels(context, card, logo, sprite);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG unavailable')), 'image/png');
  });
}
