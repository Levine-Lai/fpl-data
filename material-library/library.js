"use strict";

const byId = (id) => document.getElementById(id);
const gallery = byId("style-grid");
const search = byId("style-search");
const cardTemplate = byId("style-card");
const dialog = byId("style-dialog");
const filters = [...document.querySelectorAll("[data-filter]")];
const sections = [...document.querySelectorAll("[data-section]")];
const styleNames = {
  "full-pixel": "全身像素",
  cel: "线稿 Q 版",
  "portrait-pixel": "像素头像",
};

let category = "all";
let selectedStyle;
let trigger;
const copyTimers = new WeakMap();

function renderGallery() {
  const query = search.value.trim().toLocaleLowerCase();
  const results = materialStyles.filter((style) => {
    const searchable = [style.id, style.name, style.alias, style.project, style.signature, style.use, styleNames[style.category]]
      .join(" ").toLocaleLowerCase();
    return (category === "all" || category === style.category)
      && query.split(/\s+/).every((term) => searchable.includes(term));
  });

  const cards = results.map((style) => {
    const card = cardTemplate.content.firstElementChild.cloneNode(true);
    card.querySelector("img").src = `assets/${style.id}.webp`;
    card.querySelector(".card-meta").textContent = `${style.id.toUpperCase()} · ${styleNames[style.category]}`;
    card.querySelector(".card-title").textContent = style.name;
    card.querySelector(".card-signature").textContent = style.signature;
    card.addEventListener("click", () => {
      trigger = card;
      location.hash = style.id;
    });
    return card;
  });

  gallery.replaceChildren(...cards);
  byId("style-count").textContent = results.length;
  byId("list-status").textContent = `找到 ${results.length} 种风格`;
  byId("empty-results").hidden = results.length > 0;
}

function setCategory(value) {
  category = value;
  for (const button of filters) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === category));
  }
  renderGallery();
}

for (const button of filters) {
  button.addEventListener("click", () => setCategory(button.dataset.filter));
}
search.addEventListener("input", renderGallery);
byId("reset-filters").addEventListener("click", () => {
  search.value = "";
  setCategory("all");
  search.focus();
});

function showSection(name) {
  for (const button of sections) {
    const active = button.dataset.section === name;
    button.setAttribute("aria-pressed", String(active));
    byId(button.getAttribute("aria-controls")).hidden = !active;
  }
}

for (const button of sections) {
  button.addEventListener("click", () => showSection(button.dataset.section));
}

async function copy(text, button) {
  const label = button.dataset.copyLabel || button.textContent;
  button.dataset.copyLabel = label;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.className = "sr-only";
    dialog.append(field);
    field.select();
    let successful = false;
    try {
      successful = document.execCommand("copy");
    } finally {
      field.remove();
      button.focus();
    }
    if (!successful) {
      window.prompt("复制文本", text);
      return;
    }
  }
  clearTimeout(copyTimers.get(button));
  button.textContent = "已复制";
  byId("copy-status").textContent = `${label}成功`;
  copyTimers.set(button, setTimeout(() => {
    button.textContent = label;
    byId("copy-status").textContent = "";
  }, 1600));
}

function renderDetail(style) {
  selectedStyle = style;
  const original = `assets/posters/${style.id}.png`;
  const image = byId("poster-image");
  image.src = original;
  image.alt = `${style.project} 完整海报`;
  byId("poster-link").href = original;
  byId("poster-link").setAttribute("aria-label", `在新窗口查看${style.project}原图`);
  byId("poster-download").href = original;
  byId("poster-caption").textContent = style.project;
  byId("style-code").textContent = `${style.id.toUpperCase()} · ${style.alias}`;
  byId("style-name").textContent = style.name;
  byId("style-use").textContent = style.use;
  byId("style-example").textContent = style.example;
  byId("prompt-text").textContent = style.prompt;

  const facts = style.facts.flatMap(([label, text]) => {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = text;
    return [term, detail];
  });
  byId("facts-panel").replaceChildren(...facts);

  const archives = style.history.map(({ title, text }) => {
    const item = document.createElement("details");
    const summary = document.createElement("summary");
    const paragraph = document.createElement("p");
    const button = document.createElement("button");
    item.className = "history-item";
    summary.textContent = title;
    paragraph.className = "prompt-text";
    paragraph.textContent = text;
    button.type = "button";
    button.className = "action-button";
    button.textContent = "复制这段原提示词";
    button.addEventListener("click", () => copy(text, button));
    item.append(summary, button, paragraph);
    return item;
  });
  byId("history-panel").replaceChildren(...archives);
  sections.find((button) => button.dataset.section === "history").hidden = archives.length === 0;
  showSection("facts");
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

function syncDetail() {
  const id = location.hash.slice(1).toLowerCase();
  const style = materialStyles.find((item) => item.id === id);
  if (style) {
    renderDetail(style);
  } else if (dialog.open) {
    dialog.close();
  }
}

function closeDetail() {
  history.replaceState(null, "", location.pathname + location.search);
  dialog.close();
}

byId("close-detail").addEventListener("click", closeDetail);
dialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeDetail();
});
byId("copy-example").addEventListener("click", (event) => copy(selectedStyle.example, event.currentTarget));
byId("copy-prompt").addEventListener("click", (event) => copy(selectedStyle.prompt, event.currentTarget));
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) closeDetail();
});
dialog.addEventListener("close", () => {
  if (dialog.open) return;
  if (materialStyles.some((item) => `#${item.id}` === location.hash.toLowerCase())) {
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (trigger?.isConnected) trigger.focus();
  trigger = undefined;
});
window.addEventListener("hashchange", syncDetail);
renderGallery();
syncDetail();
