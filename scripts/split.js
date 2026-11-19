// The rules for splitting and joining journals, kept free of Foundry so the tests can run them.

export const DENSITY = 100000; // Foundry's spacing between sort values

// Sort values that put `count` new pages straight after the page `afterId`. Every page is
// renumbered so there is always room, which only touches the pages whose place changed.
export function planSort(pages, afterId, count) {
  const ordered = [...pages].sort((a, b) => a.sort - b.sort);
  const at = ordered.findIndex((p) => p.id === afterId);
  const slots = [...ordered.slice(0, at + 1), ...Array(count).fill(null), ...ordered.slice(at + 1)];
  const updates = [];
  const sorts = [];
  slots.forEach((page, i) => {
    const sort = (i + 1) * DENSITY;
    if (!page) sorts.push(sort);
    else if (page.sort !== sort) updates.push({ _id: page.id, sort });
  });
  return { updates, sorts };
}

// Pages nested under another sit one heading level deeper in the journal's page list.
export const childLevel = (level) => Math.min((level ?? 1) + 1, 6);

// A link like @UUID[.abc] means "page abc in this journal". Moved to another journal it would
// point at nothing, so it is written out in full.
export function absolutize(html, journalUuid) {
  return (html ?? "").replace(/@UUID\[\.(?!\.)([^\].#]+)/g, `@UUID[${journalUuid}.JournalEntryPage.$1`);
}

// Point links at headings that moved to their new page. `moves` maps an old heading slug to
// { uuid, id, journal, slug }, where slug is null for a heading that became the page title.
// `here` is the journal holding the text and `origin` the journal of the page that was split.
export function rewriteLinks(html, { from, fromId, here, origin, moves }) {
  let count = 0;
  const out = (html ?? "").replace(/@UUID\[([^\]#]+)#([^\]]+)\]/g, (link, target, slug) => {
    const relative = target === `.${fromId}`;
    if (target !== from && !(relative && here === origin)) return link;
    const move = moves.get(slug);
    if (!move) return link;
    count++;
    const to = relative && move.journal === here ? `.${move.id}` : move.uuid;
    return `@UUID[${to}${move.slug ? `#${move.slug}` : ""}]`;
  });
  return { html: out, count };
}

// The highest permission each user had on any of the journals.
export function mergeOwnership(list) {
  const out = {};
  for (const ownership of list) {
    for (const [user, level] of Object.entries(ownership ?? {})) out[user] = Math.max(out[user] ?? -Infinity, level);
  }
  return out;
}

// Pages for one journal made from several. A journal with a single page gives that page its own
// name, so splitting into entries and joining again comes back to the same page names. Pages that
// only inherited their permissions take them from their old journal.
export function joinPages(journals, { inherit = -1 } = {}) {
  const pages = [];
  for (const journal of journals) {
    const own = [...journal.pages].sort((a, b) => a.sort - b.sort);
    for (const page of own) {
      const { _id, category, ...data } = page;
      const ownership = data.ownership ?? {};
      const inherits = Object.keys(ownership).every((k) => k === "default") && (ownership.default ?? inherit) === inherit;
      pages.push({
        ...data,
        name: own.length === 1 ? journal.name : data.name,
        ownership: inherits ? { ...journal.ownership } : ownership,
        text: data.text ? { ...data.text, content: absolutize(data.text.content, journal.uuid) } : data.text,
        sort: (pages.length + 1) * DENSITY,
      });
    }
  }
  return pages;
}
