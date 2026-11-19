import { DENSITY, planSort, childLevel, absolutize, rewriteLinks, mergeOwnership, joinPages } from "./split.js";
import { headingLevels, previewTitles, splitHtml } from "./dom.js";

const MODULE_ID = "journal-splitter";
const { DialogV2 } = foundry.applications.api;
const HTML = CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML;

const t = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));
const escape = (text) => foundry.utils.escapeHTML(text);
const buildTOC = (elements) => CONFIG.JournalEntryPage.documentClass.buildTOC(elements);
const locked = (doc) => !!(doc.pack && game.packs.get(doc.pack)?.locked);

const levelsOf = (page) => headingLevels(page.text?.content, buildTOC);
const canSplit = (page) => page?.type === "text" && page.parent?.isOwner && !locked(page.parent)
  && Object.keys(levelsOf(page)).length > 0;
const canMakeEntries = () => JournalEntry.canUserCreate(game.user) && Folder.canUserCreate(game.user);

/* -------------------------------------------- */
/*  Splitting                                   */
/* -------------------------------------------- */

// Splits `page` at its headings of `level` and above. The parts become pages right after it in
// the same journal, or journal entries in a new folder. With `trim`, the original page keeps only
// the text before the first heading, and links to the moved headings are pointed at their new
// pages.
async function split(page, { level, target = "pages", nest = true, trim = true } = {}) {
  const journal = page.parent;
  const { intro, sections } = splitHtml(page.text.content, level, buildTOC);
  if (!sections.length) return ui.notifications.warn(t("JSPLIT.Error.NoHeadings"));
  const title = (s, i) => s.title || `${page.name} ${i + 1}`;
  const ownership = page.toObject().ownership;

  let made;
  if (target === "entries") {
    const folder = await Folder.implementation.create({
      name: page.name, type: "JournalEntry", folder: journal.folder?.id ?? null, sorting: "m",
    }, { pack: journal.pack });
    const entries = await JournalEntry.implementation.createDocuments(sections.map((s, i) => ({
      name: title(s, i), folder: folder.id, sort: (i + 1) * DENSITY, ownership: journal.toObject().ownership,
      pages: [{ name: title(s, i), type: "text", ownership, text: { content: absolutize(s.html, journal.uuid), format: HTML } }],
    })), { pack: journal.pack });
    // Foundry doesn't hand created documents back in the order they were sent.
    made = entries.sort((a, b) => a.sort - b.sort).map((e) => e.pages.contents[0]);
  } else {
    const { updates, sorts } = planSort(journal.pages.map((p) => ({ id: p.id, sort: p.sort })), page.id, sections.length);
    if (updates.length) await journal.updateEmbeddedDocuments("JournalEntryPage", updates);
    made = await journal.createEmbeddedDocuments("JournalEntryPage", sections.map((s, i) => ({
      name: title(s, i), type: "text", sort: sorts[i], category: page.category, ownership,
      title: { show: true, level: nest ? childLevel(page.title.level) : page.title.level },
      text: { content: s.html, format: HTML },
    })));
    made.sort((a, b) => a.sort - b.sort);
  }

  let links = 0;
  if (trim) {
    await page.update({ "text.content": intro, "text.format": HTML });
    links = await fixLinks(page, sections, made);
  }
  ui.notifications.info(t(links ? "JSPLIT.DoneLinks" : "JSPLIT.Done", { count: made.length, links }));
  return made;
}

// Every journal page that linked to a heading now on another page gets pointed at that page.
async function fixLinks(page, sections, made) {
  const moves = new Map();
  sections.forEach((s, i) => {
    for (const { old, slug } of s.moves) moves.set(old, { uuid: made[i].uuid, id: made[i].id, journal: made[i].parent.id, slug });
  });
  const origin = page.parent.id;
  const journals = page.pack ? await game.packs.get(page.pack).getDocuments() : game.journal.contents;
  let count = 0;
  for (const journal of journals) {
    if (!journal.isOwner) continue;
    const updates = [];
    for (const p of journal.pages) {
      if (p.type !== "text" || !p.text.content) continue;
      const out = rewriteLinks(p.text.content, { from: page.uuid, fromId: page.id, here: journal.id, origin, moves });
      if (!out.count) continue;
      count += out.count;
      updates.push({ _id: p.id, "text.content": out.html });
    }
    if (updates.length) await journal.updateEmbeddedDocuments("JournalEntryPage", updates);
  }
  return count;
}

function splitForm(pages, chosen) {
  const page = chosen ?? pages[0];
  const choosePage = pages.length > 1
    ? `<div class="form-group"><label>${t("JSPLIT.Dialog.Page")}</label><div class="form-fields"><select name="page">
        ${pages.map((p) => `<option value="${p.id}"${p === page ? " selected" : ""}>${escape(p.name)}</option>`).join("")}
      </select></div></div>`
    : "";
  const entries = canMakeEntries();
  return `${choosePage}
    <div class="form-group"><label>${t("JSPLIT.Dialog.Level")}</label><div class="form-fields"><select name="level"></select></div></div>
    <div class="form-group"><label>${t("JSPLIT.Dialog.Target")}</label><div class="form-fields"><select name="target">
      <option value="pages">${t("JSPLIT.Dialog.Pages")}</option>
      ${entries ? `<option value="entries">${t("JSPLIT.Dialog.Entries")}</option>` : ""}
    </select></div></div>
    <div class="form-group"><label class="checkbox"><input type="checkbox" name="nest" checked> ${t("JSPLIT.Dialog.Nest")}</label></div>
    <div class="form-group"><label class="checkbox"><input type="checkbox" name="trim" checked> ${t("JSPLIT.Dialog.Trim")}</label>
      <p class="hint">${t("JSPLIT.Dialog.TrimHint")}</p></div>
    <fieldset><legend>${t("JSPLIT.Dialog.Preview")}</legend><ol class="journal-splitter-preview"></ol></fieldset>`;
}

// The level choices and the preview follow the chosen page and level.
function wireForm(form, pages) {
  const page = () => pages.find((p) => p.id === form.elements.page?.value) ?? pages[0];
  const fillLevels = () => {
    const counts = levelsOf(page());
    const levels = Object.keys(counts).map(Number).sort();
    // Start on the first level that makes more than one part: a page often has a single top heading.
    const pick = levels.find((l) => previewTitles(page().text.content, l, buildTOC).length > 1) ?? levels[0];
    form.elements.level.innerHTML = levels.map((l) => `<option value="${l}"${l === pick ? " selected" : ""}>
      ${t("JSPLIT.Dialog.LevelOption", { level: l, count: previewTitles(page().text.content, l, buildTOC).length })}</option>`).join("");
  };
  const fillPreview = () => {
    const titles = previewTitles(page().text.content, Number(form.elements.level.value), buildTOC);
    form.querySelector(".journal-splitter-preview").innerHTML = titles
      .map((title, i) => `<li>${escape(title || `${page().name} ${i + 1}`)}</li>`).join("");
  };
  const fillNest = () => { form.elements.nest.disabled = form.elements.target.value !== "pages"; };
  form.elements.page?.addEventListener("change", () => { fillLevels(); fillPreview(); });
  form.elements.level.addEventListener("change", fillPreview);
  form.elements.target.addEventListener("change", fillNest);
  fillLevels(); fillPreview(); fillNest();
}

async function openSplit(page, pages = [page]) {
  pages = pages.filter(canSplit);
  if (!pages.length) return ui.notifications.warn(t("JSPLIT.Error.NoHeadings"));
  const result = await DialogV2.prompt({
    window: { title: t("JSPLIT.Dialog.Title", { page: (pages.includes(page) ? page : pages[0]).name }), icon: "fa-solid fa-scissors" },
    position: { width: 480 },
    content: splitForm(pages, pages.includes(page) ? page : undefined),
    render: (event, dialog) => wireForm(dialog.element.querySelector("form") ?? dialog.element, pages),
    ok: {
      label: "JSPLIT.Dialog.Confirm",
      icon: "fa-solid fa-scissors",
      callback: (event, button) => {
        const els = button.form.elements;
        return { page: els.page?.value, level: Number(els.level.value), target: els.target.value, nest: els.nest.checked, trim: els.trim.checked };
      },
    },
  });
  if (!result) return;
  const chosen = pages.find((p) => p.id === result.page) ?? pages[0];
  return split(chosen, result);
}

/* -------------------------------------------- */
/*  Joining                                     */
/* -------------------------------------------- */

const folderJournals = (folder) => [...folder.contents]
  .sort((a, b) => (folder.sorting === "a" ? a.name.localeCompare(b.name, game.i18n.lang) : a.sort - b.sort));

// One new journal with the pages of every journal in the folder, placed next to the folder.
// The old journals stay as they are.
async function join(folder) {
  const journals = folderJournals(folder);
  const pages = joinPages(journals.map((j) => ({ name: j.name, uuid: j.uuid, ownership: j.toObject().ownership, pages: j.pages.map((p) => p.toObject()) })),
    { inherit: CONST.DOCUMENT_OWNERSHIP_LEVELS.INHERIT });
  const journal = await JournalEntry.implementation.create({
    name: folder.name, folder: folder.folder?.id ?? null, pages,
    ownership: mergeOwnership(journals.map((j) => j.toObject().ownership)),
  });
  ui.notifications.info(t("JSPLIT.Joined", { name: journal.name, count: pages.length }));
  return journal;
}

async function openJoin(folder) {
  const ok = await DialogV2.confirm({
    window: { title: "JSPLIT.Join.Title", icon: "fa-solid fa-object-group" },
    content: `<p>${t("JSPLIT.Join.Text", { count: folder.contents.length, folder: escape(folder.name) })}</p>`,
  });
  if (ok) return join(folder);
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

Hooks.once("ready", () => {
  game.modules.get(MODULE_ID).api = { split, join, openSplit, openJoin };
});

// Right-click a page in the journal's page list.
Hooks.on("getJournalEntryPageContextOptions", (app, options) => {
  const page = (li) => app.document.pages.get(li.dataset.pageId);
  options.push({
    label: "JSPLIT.Menu.Split",
    icon: "fa-solid fa-scissors",
    visible: (li) => canSplit(page(li)),
    onClick: (event, li) => openSplit(page(li)),
  });
});

// Right-click a journal in the sidebar or in a compendium.
Hooks.on("getJournalEntryContextOptions", (app, options) => {
  const journal = (li) => app.collection?.get(li.closest("[data-entry-id]")?.dataset.entryId);
  const pages = (li) => (journal(li)?.pages.contents ?? []).sort((a, b) => a.sort - b.sort);
  options.push({
    label: "JSPLIT.Menu.Split",
    icon: "fa-solid fa-scissors",
    visible: (li) => journal(li) instanceof JournalEntry && pages(li).some(canSplit),
    onClick: (event, li) => openSplit(pages(li).find(canSplit), pages(li)),
  });
});

// Right-click a journal folder in the sidebar.
Hooks.on("getFolderContextOptions", (app, options) => {
  if (app.documentName !== "JournalEntry" || app.collection !== game.journal) return;
  const folder = (li) => game.folders.get(li.closest("[data-folder-id]")?.dataset.folderId);
  options.push({
    label: "JSPLIT.Menu.Join",
    icon: "fa-solid fa-object-group",
    visible: (li) => folder(li)?.contents.length > 1 && JournalEntry.canUserCreate(game.user),
    onClick: (event, li) => openJoin(folder(li)),
  });
});
