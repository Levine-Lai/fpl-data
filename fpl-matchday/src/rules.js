export function ruleFraction(numerator, denominator) {
  return `<span class="rule-fraction"><span>${numerator}</span><span class="sr-only">除以</span><span>${denominator}</span></span>`;
}

export function ruleSections(text, escape) {
  const inline = line => escape(line)
    .replace(/(?:\*\*撞选该球员的人数 ÷ 本场独选玩家人数 × 该撞选球员有效得分\*\*|\{\{撞选公式\}\})(。?)/g,
      (_, punctuation) => `<span class="rule-equation">${ruleFraction('撞选该球员的人数', '本场独选玩家人数')} <span>× 该撞选球员有效得分${punctuation}</span></span>`)
    .replace(/==(.+?)==/g, '<mark>$1</mark>')
    .replace(/\*\*(.+?)\*\*/g, '<mark>$1</mark>');
  const sections = [];
  let blocks = [];
  let items = [];
  let listTag = 'ul';
  const finishList = () => {
    if (!items.length) return;
    blocks.push(`<${listTag}>${items.join('')}</${listTag}>`);
    items = [];
  };
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const listItem = line.match(/^(-|\d+\.) (.+)$/);
    if (listItem) {
      const tag = listItem[1] === '-' ? 'ul' : 'ol';
      if (listTag !== tag) finishList();
      listTag = tag;
      const title = tag === 'ol' ? listItem[2].match(/^\*\*(.+?)\*\*\s*/) : null;
      items.push(`<li>${title ? `<strong>${escape(title[1])}</strong> ` : ''}${inline(listItem[2].slice(title?.[0].length ?? 0))}</li>`);
      continue;
    }
    finishList();
    if (!line) continue;
    if (line.startsWith('## ')) {
      if (blocks.length) sections.push(`<section>${blocks.join('')}</section>`);
      blocks = [`<h2>${escape(line.slice(3).replace(/\*\*|==/g, ''))}</h2>`];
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
