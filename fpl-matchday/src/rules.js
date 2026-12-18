export function ruleSections(text, escape) {
  const inline = line => escape(line)
    .replace(/==(.+?)==/g, '<mark>$1</mark>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  const sections = [];
  let blocks = [];
  let items = [];
  const finishList = () => {
    if (!items.length) return;
    blocks.push(`<ul>${items.join('')}</ul>`);
    items = [];
  };
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('- ')) {
      items.push(`<li>${inline(line.slice(2))}</li>`);
      continue;
    }
    finishList();
    if (!line) continue;
    if (line.startsWith('## ')) {
      if (blocks.length) sections.push(`<section>${blocks.join('')}</section>`);
      blocks = [`<h2>${inline(line.slice(3))}</h2>`];
    } else if (line.startsWith('> ')) {
      blocks.push(`<p class="rules-example">${inline(line.slice(2))}</p>`);
    } else {
      blocks.push(`<p>${inline(line)}</p>`);
    }
  }
  finishList();
  if (blocks.length) sections.push(`<section>${blocks.join('')}</section>`);
  return sections.join('');
}
