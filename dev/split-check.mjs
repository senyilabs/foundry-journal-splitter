// End-to-end check in the victory-test world as the GM "Tester".
// Run from this folder with Foundry up: node dev/split-check.mjs
import { chromium } from "playwright-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log("FAIL  watchdog: stuck for 4 minutes"); process.exit(1); }, 240000);
const b = await chromium.launch();
const errs = [];
async function login(name) {
  const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  p.on("pageerror", (e) => errs.push(`${name} pageerror: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error" && !/404/.test(m.text())) errs.push(`${name} console: ${m.text().slice(0, 400)}`); });
  let id;
  for (let tries = 0; !id && tries < 20; tries++) {
    if (tries) await sleep(3000);
    await p.goto("http://localhost:30000/join", { waitUntil: "networkidle" });
    id = await p.evaluate((n) => [...document.querySelectorAll("select[name=userId] option")].find((o) => o.textContent.trim() === n)?.value, name);
  }
  await p.selectOption("select[name=userId]", id);
  await p.click("button[name=join]");
  await p.waitForFunction(() => globalThis.game?.ready === true, null, { timeout: 60000 });
  return p;
}
const check = (label, ok, detail = "") => console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + JSON.stringify(detail) : ""}`);

let gm = await login("Tester");
await gm.evaluate(async () => {
  const config = game.settings.get("core", "moduleConfiguration");
  if (!config["journal-splitter"]) await game.settings.set("core", "moduleConfiguration", { ...config, "journal-splitter": true });
});
await gm.evaluate(() => game.socket.emit("reload"));
await sleep(1500);
await gm.close();
gm = await login("Tester");
await sleep(2000);
check("module active", await gm.evaluate(() => game.modules.get("journal-splitter")?.active));

/* Split into pages, nested, with links fixed. */
const r1 = await gm.evaluate(async () => {
  for (const j of game.journal.filter((j) => j.getFlag("world", "jsTest") || j.folder?.getFlag("world", "jsTest"))) await j.delete();
  for (const f of game.folders.filter((f) => f.getFlag("world", "jsTest") || f.name === "Rooms")) if (game.folders.has(f.id)) await f.delete({ deleteSubfolders: true, deleteContents: true });
  for (const j of game.journal.filter((j) => j.name === "Rooms")) await j.delete();
  const flags = { world: { jsTest: true } };
  const folder = await Folder.create({ name: "JS Test", type: "JournalEntry", flags });
  const d = await JournalEntry.create({ name: "Dungeon", folder: folder.id, flags, pages: [
    { name: "Overview", type: "text", sort: 100, text: { content: "<p>start</p>" } },
    { name: "Areas", type: "text", sort: 200, text: { content: "" } },
    { name: "Appendix", type: "text", sort: 300, text: { content: "<p>end</p>" } },
  ] });
  const id = (n) => d.pages.getName(n).id;
  await d.updateEmbeddedDocuments("JournalEntryPage", [
    { _id: id("Areas"), "text.content": `<p>Intro text about the dungeon.</p>
<div class="box"><h2>1. Entrance</h2><p>A big door.</p><h3>Treasure</h3><p>10 gp</p></div>
<h2>2. Hall</h2><p>Long hall <img src="icons/svg/door-closed.svg"> see @UUID[.${id("Overview")}]{overview}.</p><h3>Treasure</h3><p>Gem</p>
<section><h2>3. Crypt</h2><p>Bones.</p></section><p>&nbsp;</p>` },
  ]);
  const areas = d.pages.get(id("Areas"));
  const slugs = Object.keys(CONFIG.JournalEntryPage.documentClass.buildTOC([...new DOMParser().parseFromString(areas.text.content, "text/html").body.children]));
  await d.updateEmbeddedDocuments("JournalEntryPage", [{ _id: id("Overview"), "text.content": `<p>start @UUID[.${areas.id}#${slugs[4]}]{crypt}</p>` }]);
  const index = await JournalEntry.create({ name: "Index", folder: folder.id, flags, pages: [{ name: "Links", type: "text", text: { content:
    `<p>@UUID[${areas.uuid}#${slugs[2]}]{Hall} @UUID[${areas.uuid}#${slugs[3]}]{Hall treasure} @UUID[${areas.uuid}#${slugs[1]}]{Entrance treasure} @UUID[${areas.uuid}]{Areas}</p>` } }] });

  await game.modules.get("journal-splitter").api.split(areas, { level: 2, target: "pages", nest: true, trim: true });
  const pages = d.pages.contents.sort((a, b) => a.sort - b.sort);
  const by = (n) => d.pages.getName(n);
  return {
    slugs,
    order: pages.map((p) => `${p.name}@${p.title.level}`),
    areas: by("Areas").text.content,
    entrance: by("1. Entrance").text.content,
    hall: by("2. Hall").text.content,
    crypt: by("3. Crypt").text.content,
    overview: by("Overview").text.content,
    index: index.pages.contents[0].text.content,
    ids: { overview: id("Overview"), areas: areas.uuid, entrance: by("1. Entrance").uuid, hall: by("2. Hall").uuid, crypt: by("3. Crypt").id },
  };
});
check("pages in order, nested one level", r1.order.join(",") === "Overview@1,Areas@1,1. Entrance@2,2. Hall@2,3. Crypt@2,Appendix@1", r1.order);
check("original keeps only the intro", r1.areas === "<p>Intro text about the dungeon.</p>", r1.areas);
check("section keeps its layout box, loses its heading", r1.entrance === `<div class="box"><p>A big door.</p><h3>Treasure</h3><p>10 gp</p></div>`, r1.entrance);
check("image and sibling link kept", r1.hall.includes("<img") && r1.hall.includes(`@UUID[.${r1.ids.overview}]{overview}`), r1.hall);
check("empty leftovers trimmed", r1.crypt === "<section><p>Bones.</p></section>", r1.crypt);
check("same-journal link follows its heading", r1.overview === `<p>start @UUID[.${r1.ids.crypt}]{crypt}</p>`, [r1.overview, r1.ids]);
check("links from another journal follow", r1.index === `<p>@UUID[${r1.ids.hall}]{Hall} @UUID[${r1.ids.hall}#treasure]{Hall treasure} @UUID[${r1.ids.entrance}#treasure]{Entrance treasure} @UUID[${r1.ids.areas}]{Areas}</p>`, [r1.index, r1.ids]);

/* Split into entries in a new folder, then join them back. */
const r2 = await gm.evaluate(async () => {
  const flags = { world: { jsTest: true } };
  const folder = game.folders.find((f) => f.getFlag("world", "jsTest"));
  const cave = await JournalEntry.create({ name: "Cave", folder: folder.id, flags, ownership: { default: 2 }, pages: [
    { name: "Map", type: "text", sort: 100, text: { content: "<p>map</p>" } },
    { name: "Rooms", type: "text", sort: 200, text: { content: "" } },
  ] });
  const map = cave.pages.getName("Map"), rooms = cave.pages.getName("Rooms");
  await rooms.update({ "text.content": `<h1>Rooms</h1><p>Two rooms.</p><h2>A</h2><p>First @UUID[.${map.id}]{map}</p><h2>B</h2><p>Second</p>` });
  const other = await JournalEntry.create({ name: "Other", folder: folder.id, flags, pages: [{ name: "x", type: "text", text: { content: `@UUID[${rooms.uuid}#b]{B}` } }] });

  const api = game.modules.get("journal-splitter").api;
  await api.split(rooms, { level: 2, target: "entries", trim: true });
  const made = game.folders.find((f) => f.name === "Rooms" && f.folder?.id === folder.id);
  const entries = made ? made.contents.sort((a, b) => a.sort - b.sort) : [];
  const out = {
    folder: made && { sorting: made.sorting, names: entries.map((e) => `${e.name}:${e.pages.size}:${e.ownership.default}`) },
    rooms: rooms.text.content,
    a: entries[0]?.pages.contents[0].text.content,
    other: other.pages.contents[0].text.content,
    want: { map: map.uuid, b: entries[1]?.pages.contents[0].uuid },
  };
  const joined = await api.join(made);
  out.joined = { name: joined.name, folder: joined.folder?.id === folder.id, pages: joined.pages.contents.sort((a, b) => a.sort - b.sort).map((p) => p.name), ownership: joined.ownership.default };
  return out;
});
check("entries made in a manually sorted folder", r2.folder?.sorting === "m" && r2.folder.names.join(",") === "A:1:2,B:1:2", r2.folder);
check("original keeps its intro", r2.rooms === "<h1>Rooms</h1><p>Two rooms.</p>", r2.rooms);
check("sibling link made absolute in the new entry", r2.a === `<p>First @UUID[${r2.want.map}]{map}</p>`, r2.a);
check("link follows the heading into its entry", r2.other === `@UUID[${r2.want.b}]{B}`, r2.other);
check("join makes one journal next to the folder", r2.joined.name === "Rooms" && r2.joined.folder && r2.joined.pages.join(",") === "A,B" && r2.joined.ownership === 2, r2.joined);

/* The menus and the dialog. */
const menu = async (selector) => {
  await gm.locator(selector).first().scrollIntoViewIfNeeded();
  await gm.locator(selector).first().click({ button: "right" });
  await sleep(400);
  const items = await gm.evaluate(() => [...document.querySelectorAll("#context-menu .context-item")].map((e) => e.textContent.trim()));
  return items;
};
const label = (key) => gm.evaluate((k) => game.i18n.localize(k), key);
const splitLabel = await label("JSPLIT.Menu.Split");

await gm.evaluate(() => { ui.sidebar.expand(); ui.sidebar.changeTab("journal", "primary"); });
await sleep(500);
const dId = await gm.evaluate(() => game.journal.getName("Dungeon").id);
const iId = await gm.evaluate(() => game.journal.getName("Index").id);
const fId = await gm.evaluate(() => game.folders.find((f) => f.getFlag("world", "jsTest")).id);
if (!(await gm.evaluate((f) => document.querySelector(`#journal [data-folder-id="${f}"]`)?.classList.contains("expanded"), fId))) {
  await gm.evaluate((f) => document.querySelector(`#journal [data-folder-id="${f}"] > .folder-header`).click(), fId);
}
await sleep(500);
check("sidebar menu offers split for a journal with headings", (await menu(`#journal [data-entry-id="${dId}"]`)).includes(splitLabel));
await gm.keyboard.press("Escape");
check("sidebar menu has no split for a journal without headings", !(await menu(`#journal [data-entry-id="${iId}"]`)).includes(splitLabel));
await gm.keyboard.press("Escape");
check("folder menu offers join", (await menu(`#journal [data-folder-id="${fId}"] > .folder-header`)).includes(await label("JSPLIT.Menu.Join")));
await gm.keyboard.press("Escape");

const hallId = await gm.evaluate(async () => {
  const d = game.journal.getName("Dungeon");
  await d.sheet.render({ force: true });
  return d.pages.getName("2. Hall").id;
});
await sleep(1500);
const items = await menu(`.journal-entry .toc [data-page-id="${hallId}"]`);
check("page menu offers split", items.includes(splitLabel), items);
await gm.evaluate((l) => [...document.querySelectorAll("#context-menu .context-item")].find((e) => e.textContent.trim() === l).click(), splitLabel);
await sleep(800);
const dialog = await gm.evaluate(() => {
  const d = [...document.querySelectorAll("dialog.application")].at(-1);
  return d && { levels: [...d.querySelectorAll("select[name=level] option")].map((o) => o.value), preview: [...d.querySelectorAll(".journal-splitter-preview li")].map((l) => l.textContent) };
});
check("dialog offers the page's heading levels with a preview", dialog?.levels.join() === "3" && dialog.preview.join() === "Treasure", dialog);
await gm.screenshot({ path: "dev/dialog.png" });
await gm.evaluate(() => [...document.querySelectorAll("dialog.application")].at(-1).querySelector("button[data-action=ok]").click());
await sleep(1500);
const after = await gm.evaluate(() => game.journal.getName("Dungeon").pages.contents.sort((a, b) => a.sort - b.sort).map((p) => `${p.name}@${p.title.level}`));
check("splitting from the dialog nests under the page", after.join(",") === "Overview@1,Areas@1,1. Entrance@2,2. Hall@2,Treasure@3,3. Crypt@2,Appendix@1", after);
await gm.screenshot({ path: "dev/journal.png" });

check("no errors in the browser", errs.length === 0, errs.slice(0, 5));
await b.close();
process.exit(0);
