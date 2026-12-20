import crestIndex from './media/club-crests.json';
import './style.css';
import './card-gallery.css';

const teams = [
  {
    id: 'arsenal', name: '阿森纳', code: 3, short: 'ARS',
    players: [
      ['bukayo-saka', 'Bukayo Saka', 223340],
      ['riccardo-calafiori', 'Riccardo Calafiori', 466075],
      ['ben-white', 'Ben White', 198869],
      ['declan-rice', 'Declan Rice', 'declan-rice-standard', 'declan-rice-gold'],
    ],
  },
  {
    id: 'aston-villa', name: '阿斯顿维拉', code: 7, short: 'AVL',
    players: [
      ['nicolas-jackson', 'Nicolas Jackson', 517052], ['john-mcginn', 'John McGinn', 122806],
      ['zion-suzuki', 'Zion Suzuki', 433969], ['marco-bizot', 'Marco Bizot', 72147],
      ['james-wright', 'James Wright', 481283], ['matty-cash', 'Matty Cash', 199796],
      ['victor-lindelof', 'Victor Lindelöf', 184667], ['taylor-harwood-bellis', 'Taylor Harwood-Bellis', 245719],
      ['tyrone-mings', 'Tyrone Mings', 149484], ['matteo-ruggeri', 'Matteo Ruggeri', 487992],
      ['pau-torres', 'Pau Torres', 244954], ['ian-maatsen', 'Ian Maatsen', 441302],
      ['aaron-wan-bissaka', 'Aaron Wan-Bissaka', 214590], ['ross-barkley', 'Ross Barkley', 88894],
      ['boubacar-kamara', 'Boubacar Kamara', 226944], ['emiliano-buendia', 'Emiliano Buendía', 195546],
      ['alejandro-garnacho', 'Alejandro Garnacho', 493105], ['ibrahim-mbaye', 'Ibrahim Mbaye', 638987],
      ['amadou-onana', 'Amadou Onana', 449871], ['lamare-bogarde', 'Lamare Bogarde', 515597],
      ['leon-goretzka', 'Leon Goretzka', 119090], ['joao-gomes', 'João Gomes', 448089],
      ['johan-manzambi', 'Johan Manzambi', 614071], ['alysson', 'Alysson', 653481],
      ['george-hemmings', 'George Hemmings', 577285], ['tammy-abraham', 'Tammy Abraham', 173879],
      ['brian-madjo', 'Brian Madjo', 690838],
    ],
  },
  {
    id: 'man-city', name: '曼城', code: 43, short: 'MCI',
    players: [['erling-haaland', 'Erling Haaland', 223094]],
  },
];

function crest({ code, short }) {
  const { columns, rows, codes } = crestIndex;
  const index = codes.indexOf(code);
  const position = `${index % columns / (columns - 1) * 100}% ${Math.floor(index / columns) / (rows - 1) * 100}%`;
  return `<span class="crest crest-packed" aria-hidden="true"><span class="crest-short">${short}</span><span class="crest-art" style="background-position:${position};background-size:${columns * 100}% ${rows * 100}%"></span></span>`;
}

function slot(name, label, asset) {
  const caption = `<span class="gallery-slot-label">${label}</span>`;
  if (!asset) return `<div class="gallery-slot">${caption}<div class="gallery-frame gallery-empty" aria-label="${label}，空卡位"></div></div>`;
  const album = typeof asset === 'number';
  const full = album ? `../album/2026/${asset}.webp` : `./art/${asset}.webp`;
  const thumbnail = album ? full : `./art/${asset}-preview.webp`;
  return `<div class="gallery-slot">${caption}
    <button class="gallery-frame gallery-card" type="button" data-card="${full}" data-title="${name} · ${label}" aria-label="查看 ${name} ${label}" aria-haspopup="dialog">
      <img src="${thumbnail}" alt="" width="420" height="588" loading="lazy" decoding="async">
    </button>
  </div>`;
}

const navigation = document.querySelector('.gallery-teams');
const catalog = document.querySelector('.gallery-catalog');
navigation.innerHTML = teams.map(team => `<a class="gallery-team-link" href="#${team.id}">${crest(team)}${team.name}</a>`).join('');
catalog.innerHTML = teams.map(team => `
  <section class="gallery-team" id="${team.id}" aria-labelledby="${team.id}-heading">
    <div class="gallery-team-heading">
      ${crest(team)}<h2 id="${team.id}-heading">${team.name}</h2><span>${team.players.length} 人</span>
    </div>
    <div class="gallery-players">
      ${team.players.map(([id, name, standard, gold]) => `
        <article class="gallery-player panel" id="${id}" aria-labelledby="${id}-name">
          <h3 id="${id}-name" lang="en">${name}</h3>
          <div class="gallery-slots">
            ${slot(name, '普通', standard)}${slot(name, '黄金', gold)}${slot(name, '特殊闪卡', id)}
          </div>
        </article>`).join('')}
    </div>
  </section>`).join('');

function updateTeamLink() {
  const target = document.getElementById(location.hash.slice(1));
  const team = target?.closest('.gallery-team');
  for (const link of navigation.querySelectorAll('a')) {
    if (link.hash === `#${team?.id}`) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}

window.addEventListener('hashchange', updateTeamLink);
updateTeamLink();
document.getElementById(location.hash.slice(1))?.scrollIntoView();

const preferences = 'chosen-1-gallery-display';
const form = document.querySelector('.gallery-form');
const { size, ratio, columns } = form.elements;
const output = form.querySelector('output');
try {
  const saved = JSON.parse(localStorage.getItem(preferences));
  if (saved && Number.isFinite(saved.size)) size.value = saved.size;
  if (saved && [...ratio.options].some(option => option.value === saved.ratio)) ratio.value = saved.ratio;
  if (saved && [...columns.options].some(option => option.value === saved.columns)) columns.value = saved.columns;
} catch {
  // Display settings are optional when browser storage is unavailable.
}

function applySettings() {
  catalog.style.setProperty('--card-width', `${size.value}px`);
  catalog.style.setProperty('--slot-ratio', ratio.value);
  catalog.classList.toggle('gallery-wide-special', columns.value === 'special');
  output.value = `${size.value} px`;
  try {
    localStorage.setItem(preferences, JSON.stringify({ size: size.valueAsNumber, ratio: ratio.value, columns: columns.value }));
  } catch {
    // Changes still apply for this visit.
  }
}

form.addEventListener('input', applySettings);
form.addEventListener('reset', () => queueMicrotask(applySettings));
applySettings();

const preview = document.querySelector('.gallery-preview');
const previewTitle = document.querySelector('#gallery-preview-title');
const previewArt = document.querySelector('.gallery-preview-art');
catalog.addEventListener('click', event => {
  const button = event.target.closest('[data-card]');
  if (!button) return;
  previewTitle.textContent = button.dataset.title;
  const image = new Image();
  image.width = 1060;
  image.height = 1484;
  image.alt = button.dataset.title;
  image.addEventListener('error', () => {
    if (image.isConnected) previewArt.textContent = '暂时无法载入图片';
  }, { once: true });
  previewArt.replaceChildren(image);
  image.src = button.dataset.card;
  preview.showModal();
});

preview.addEventListener('click', event => {
  if (event.target === preview) preview.close();
});
preview.addEventListener('close', () => previewArt.replaceChildren());
