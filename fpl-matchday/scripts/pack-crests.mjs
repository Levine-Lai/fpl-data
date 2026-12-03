import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const roster = JSON.parse(await readFile(new URL('../src/portrait-index.json', import.meta.url)));
const source = new URL(`../public/badges/${roster.season}/`, import.meta.url);
const filenames = (await readdir(source)).filter(name => /^\d+\.svg$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b));
if (filenames.length === 0) throw new Error('No club crests found');
const urls = await Promise.all(filenames.map(async filename =>
  `data:image/svg+xml;base64,${(await readFile(new URL(filename, source))).toString('base64')}`));
const columns = 5;
const rows = Math.ceil(urls.length / columns);
const cell = 108;
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  const sprite = await page.evaluate(async ({ urls, columns, rows, cell }) => {
    const canvas = document.createElement('canvas');
    canvas.width = columns * cell;
    canvas.height = rows * cell;
    const context = canvas.getContext('2d');
    const images = await Promise.all(urls.map(async url => {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    }));
    images.forEach((image, index) => {
      const scale = (cell - 16) / Math.max(image.naturalWidth, image.naturalHeight);
      const width = image.naturalWidth * scale;
      const height = image.naturalHeight * scale;
      const x = (index % columns) * cell + (cell - width) / 2;
      const y = Math.floor(index / columns) * cell + (cell - height) / 2;
      context.drawImage(image, x, y, width, height);
    });
    return canvas.toDataURL('image/webp', .9);
  }, { urls, columns, rows, cell });
  const output = new URL('../src/media/', import.meta.url);
  await mkdir(output, { recursive: true });
  await writeFile(new URL('club-crests.webp', output), Buffer.from(sprite.split(',')[1], 'base64'));
  const codes = filenames.map(filename => parseInt(filename));
  await writeFile(new URL('club-crests.json', output), JSON.stringify({ columns, rows, codes }) + '\n');
} finally {
  await browser.close();
}
