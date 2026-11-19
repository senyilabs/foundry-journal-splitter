// Cutting page HTML at its headings. This works on the browser's DOM, so a heading buried in
// layout boxes (common in imported adventures) comes out with the boxes still around its text.
// `buildTOC` is Foundry's own outline builder, so headings and anchors match what Foundry shows.

const MARK = "data-journal-splitter";
const KEEP = "img, video, audio, iframe, hr, table, input, svg, i, figure";

const parse = (html) => new DOMParser().parseFromString(`<!doctype html><body>${html ?? ""}</body>`, "text/html").body;
const outline = (el, buildTOC) => Object.entries(buildTOC([...el.children])).sort(([, a], [, b]) => a.order - b.order);

// How many headings each level has, to offer the split choices.
export function headingLevels(html, buildTOC) {
  const counts = {};
  for (const [, node] of outline(parse(html), buildTOC)) counts[node.level] = (counts[node.level] ?? 0) + 1;
  return counts;
}

// Titles of the parts a split at `level` would make, for the preview.
export function previewTitles(html, level, buildTOC) {
  return cutsAt(outline(parse(html), buildTOC), level).map((el) => clean(el.textContent));
}

// Cuts go at every heading of `level`, and at higher ones (a new chapter) once the first heading
// of `level` has appeared. A page title above the first room stays with the intro.
function cutsAt(nodes, level) {
  const first = nodes.findIndex(([, n]) => n.level === level);
  return first < 0 ? [] : nodes.slice(first).filter(([, n]) => n.level <= level).map(([, n]) => n.element);
}

const clean = (text) => text.replace(/\s+/g, " ").trim();

// Splits at the headings of `level` (see cutsAt). Returns the text before the first one (which
// stays on the page) and one section per heading, its heading removed since it becomes the page
// title. Each section lists where its old anchors went: { old, slug } with slug null for the
// heading that became the title.
export function splitHtml(html, level, buildTOC) {
  const body = parse(html);
  const nodes = outline(body, buildTOC);
  const cuts = cutsAt(nodes, level);
  if (!cuts.length) return { intro: html, sections: [] };
  cuts.forEach((el, i) => el.setAttribute(MARK, i));

  const doc = body.ownerDocument;
  const cut = (from, to) => {
    const range = doc.createRange();
    if (from) range.setStartBefore(from); else range.setStart(body, 0);
    if (to) range.setEndBefore(to); else range.setEnd(body, body.childNodes.length);
    const box = doc.createElement("div");
    box.append(range.cloneContents());
    return box;
  };

  // Which old anchors fall in which section.
  const owned = cuts.map(() => []);
  let at = -1;
  for (const [slug, node] of nodes) {
    const i = cuts.indexOf(node.element);
    if (i >= 0) at = i;
    if (at >= 0) owned[at].push({ slug, top: i >= 0 });
  }

  const intro = cut(null, cuts[0]);
  trim(intro);
  const sections = cuts.map((el, i) => {
    const box = cut(el, cuts[i + 1]);
    box.querySelector(`[${MARK}]`)?.remove();
    trim(box);
    const fresh = outline(box, buildTOC).map(([slug]) => slug);
    let k = 0;
    const moves = owned[i].map(({ slug, top }) => ({ old: slug, slug: top ? null : fresh[k++] ?? null }));
    return { title: clean(el.textContent), html: box.innerHTML, moves };
  });
  return { intro: intro.innerHTML, sections };
}

// Cutting through a layout box leaves empty halves of it at the edges of a part. Only the edges
// are tidied, so blank lines in the middle of the text stay where the author put them.
const blank = (n) => (n.nodeType === Node.ELEMENT_NODE
  ? !n.textContent.trim() && !n.matches(KEEP) && !n.querySelector(KEEP)
  : n.nodeType !== Node.TEXT_NODE || !n.textContent.trim());

function trim(el) {
  for (const side of ["firstChild", "lastChild"]) {
    let node = el;
    while (node) {
      while (node[side] && blank(node[side])) node[side].remove();
      node = node[side]?.nodeType === Node.ELEMENT_NODE ? node[side] : null;
    }
  }
}
