const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

const appSource = fs.readFileSync(require.resolve("../static/app.js"), "utf8");
const films = [
  { slug: "a", title: "A", normal_rating: 5, normal_stars: "★★★★★" },
  { slug: "b", title: "B", normal_rating: 5, normal_stars: "★★★★★" },
  { slug: "c", title: "C", normal_rating: 4.5, normal_stars: "★★★★½" },
  { slug: "d", title: "D", normal_rating: 4.5, normal_stars: "★★★★½" },
  { slug: "e", title: "E", normal_rating: 4, normal_stars: "★★★★" },
  { slug: "f", title: "F", normal_rating: 4, normal_stars: "★★★★" },
];

test("drop preview matches the real insertion rank and all tier-boundary shifts", () => {
  const context = vm.createContext({
    window: { scrollY: 0 },
    document: { addEventListener() {}, getElementById() { return null; } },
    requestAnimationFrame() { return 1; },
  });
  vm.runInContext(appSource, context);
  context.films = films.map((film) => ({ ...film }));

  const preview = JSON.parse(JSON.stringify(
    vm.runInContext('previewFilmMove(films, "e", "b", true)', context)
  ));
  assert.equal(preview.insertAt, 2);
  assert.equal(preview.rating, 4.5);
  assert.deepEqual(
    preview.shifts.map(({ film, before, after }) => [film.slug, before, after]),
    [["e", 4, 4.5], ["d", 4.5, 4]]
  );
  const beforeBoundary = JSON.parse(JSON.stringify(
    vm.runInContext('previewFilmMove(films, "e", "b", false)', context)
  ));
  assert.equal(beforeBoundary.rating, 5);
  assert.deepEqual(
    beforeBoundary.shifts.map(({ film, before, after }) => [film.slug, before, after]),
    [["e", 4, 5], ["b", 5, 4.5], ["d", 4.5, 4]]
  );

  const upward = JSON.parse(JSON.stringify(
    vm.runInContext('previewFilmMove(films, "b", "e", true)', context)
  ));
  assert.equal(upward.insertAt, 4);
  assert.equal(upward.rating, 4);
  assert.deepEqual(
    upward.shifts.map(({ film, before, after }) => [film.slug, before, after]),
    [["c", 4.5, 5], ["e", 4, 4.5], ["b", 5, 4]]
  );
  assert.equal(vm.runInContext('previewFilmMove(films, "a", "b", false).insertAt', context), 0);
  assert.equal(vm.runInContext('previewFilmMove(films, "e", "e", true)', context), null);

  vm.runInContext(`
    state.session = { normal_curve: { films } };
    renderAll = () => {};
    schedulePersistOrder = () => {};
    moveFilmInMasterList("e", "b", true);
  `, context);
  assert.deepEqual(context.films.map((film) => film.slug), ["a", "b", "e", "c", "d", "f"]);
  const ratings = films.map((film) => film.normal_rating);
  const actual = context.films.map((film, index) => [film.slug, film.normal_rating, ratings[index]])
    .filter(([, before, after]) => before !== after);
  assert.deepEqual(actual, preview.shifts.map(({ film, before, after }) => [film.slug, before, after]));
});

test("dropping a movie keeps the viewport fixed even when rendering changes scroll", () => {
  let scrollToCalls = 0;
  const frames = new Map();
  let nextFrameId = 0;
  const window = {
    scrollY: 480,
    scrollTo(x, y) {
      assert.equal(x, 0);
      scrollToCalls++;
      this.scrollY = y;
    },
  };
  const context = vm.createContext({
    window,
    document: { addEventListener() {}, getElementById() { return null; } },
    requestAnimationFrame(callback) { frames.set(++nextFrameId, callback); return nextFrameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  vm.runInContext(appSource, context);
  context.films = films.map((film) => ({ ...film }));
  vm.runInContext(`
    state.session = { normal_curve: { films } };
    renderAll = () => { window.scrollY = 510; };
    schedulePersistOrder = () => {};
    moveFilmInMasterList("e", "b", true);
  `, context);
  assert.equal(window.scrollY, 480);
  assert.equal(scrollToCalls, 1);
  for (let i = 0; i < 2; i++) {
    window.scrollY += 25;
    const [id, callback] = frames.entries().next().value;
    frames.delete(id);
    callback();
    assert.equal(window.scrollY, 480);
  }
  assert.equal(frames.size, 0);

  const list = { style: { paddingBottom: "" } };
  context.document.getElementById = (id) => id === "manualSortList" ? list : null;
  context.document.documentElement = {
    get scrollHeight() { return 800 + Number.parseFloat(list.style.paddingBottom || 0); },
  };
  window.innerHeight = 500;
  window.scrollY = 420;
  vm.runInContext('keepDropViewport(480)', context);
  assert.equal(list.style.paddingBottom, "180px");
  assert.equal(window.scrollY, 480);
  while (frames.size) {
    const [id, callback] = frames.entries().next().value;
    frames.delete(id);
    callback();
  }

  vm.runInContext(`
    renderAll = () => {};
    moveFilmInMasterList("e", "c", true);
  `, context);
  assert.equal(scrollToCalls, 4);
  const styles = fs.readFileSync(require.resolve("../static/styles.css"), "utf8");
  assert.match(styles, /\.manual-sort-list \{[^}]*overflow-anchor: none;/s);
  assert.doesNotMatch(styles, /content-visibility:\s*auto/);
});

test("rating shifts fill the affected rows in distinct colors", () => {
  const styles = fs.readFileSync(require.resolve("../static/styles.css"), "utf8");
  assert.match(styles, /\.sort-row\.drag-rating-up \{[^}]*background: linear-gradient\(rgba\(0, 224, 84, 0\.22\)/s);
  assert.match(styles, /\.sort-row\.drag-rating-down \{[^}]*background: linear-gradient\(rgba\(255, 128, 0, 0\.22\)/s);
  assert.match(styles, /\.sort-row\.drag-rating-up \{[^}]*box-shadow: 0 3px 0 var\(--lb-blue\);/s);
  assert.match(styles, /\.tier-separator\.drag-drop-before \{[^}]*box-shadow: 0 3px 0 var\(--lb-blue\);/s);
  assert.ok(styles.indexOf(".sort-row.drag-over-top {") > styles.indexOf(".sort-row.drag-rating-down {"));
  assert.match(styles, /\.sort-row\.drag-over-top \{[^}]*border-top: 2px solid var\(--lb-blue\);[^}]*box-shadow: 0 -3px 0 var\(--lb-blue\);/s);
  assert.match(styles, /\.sort-row\.drag-over-bottom \{[^}]*border-bottom: 2px solid var\(--lb-blue\);/s);
});

test("dragging highlights the destination tier and displaced films with their new ratings", () => {
  function classes(initial = []) {
    const set = new Set(initial);
    return {
      add(...names) { names.forEach((name) => set.add(name)); },
      remove(...names) { names.forEach((name) => set.delete(name)); },
      toggle(name, enabled) { if (enabled) set.add(name); else set.delete(name); },
      contains(name) { return set.has(name); },
    };
  }
  const rows = films.map((film) => ({
    dataset: { slug: film.slug, rank: String(films.indexOf(film) + 1) },
    classList: classes(),
    getBoundingClientRect() { return { top: 0, bottom: 100, height: 100 }; },
    removeAttribute(name) { if (name === "title") this.title = ""; },
  }));
  const tiers = [5, 4.5, 4].map((rating) => ({
    dataset: { tierRating: String(rating) },
    classList: classes(),
  }));
  const ghost = { classList: classes(["hidden"]), style: {}, offsetWidth: 320, offsetHeight: 110, innerHTML: "" };
  const list = {
    querySelectorAll(selector) {
      return selector === ".sort-row" ? rows
        : selector === ".tier-separator" ? tiers
          : tiers.filter((tier) => tier.classList.contains("drag-rating-destination") ||
            tier.classList.contains("drag-drop-before"));
    },
  };
  const context = vm.createContext({
    window: { innerWidth: 800, innerHeight: 600 },
    document: {
      addEventListener() {},
      getElementById(id) { return id === "manualSortList" ? list : null; },
      elementFromPoint() { return { closest() { return rows[1]; } }; },
      querySelectorAll(selector) { return selector === ".sort-row" ? rows : tiers; },
    },
  });
  vm.runInContext(appSource, context);
  context.films = films.map((film) => ({ ...film }));
  context.ghost = ghost;
  vm.runInContext(`
    state.session = { normal_curve: { films } };
    dragController.active = true;
    dragController.slug = "e";
    dragController.title = "E";
    ensureDragGhost = () => ghost;
    updateDragTargetAtPoint(100, 30);
  `, context);
  assert.equal(tiers[0].classList.contains("drag-rating-destination"), true);
  assert.equal(tiers[0].classList.contains("drag-drop-before"), false);
  assert.equal(rows[1].classList.contains("drag-over-top"), true);
  assert.equal(rows[1].classList.contains("drag-rating-down"), true);
  assert.equal(rows[3].classList.contains("drag-rating-down"), true);
  assert.match(ghost.innerHTML, /#2 · ★★★★★.*was ★★★★/s);
  assert.match(ghost.innerHTML, /↓ B: ★★★★★ → ★★★★½/);
  assert.match(ghost.innerHTML, /↓ D: ★★★★½ → ★★★★/);
  assert.equal(ghost.classList.contains("hidden"), false);
  vm.runInContext("updateDragTargetAtPoint(100, 70)", context);
  assert.equal(tiers[0].classList.contains("drag-rating-destination"), false);
  assert.equal(tiers[1].classList.contains("drag-rating-destination"), true);
  assert.equal(tiers[1].classList.contains("drag-drop-before"), true);
  assert.equal(rows[1].classList.contains("drag-over-bottom"), false);
  assert.equal(rows[1].classList.contains("drag-rating-down"), false);
  assert.equal(rows[1].title, "");
  assert.equal(rows[3].classList.contains("drag-rating-down"), true);
  assert.match(ghost.innerHTML, /#3 · ★★★★½.*was ★★★★/s);
  assert.doesNotMatch(ghost.innerHTML, /↓ B:/);
  assert.match(ghost.innerHTML, /↓ D: ★★★★½ → ★★★★/);
  vm.runInContext("updateDragTargetAtPoint(100, 30)", context);
  assert.equal(tiers[1].classList.contains("drag-drop-before"), false);
  assert.equal(rows[1].classList.contains("drag-over-top"), true);
  vm.runInContext("clearDragHighlights()", context);
  assert.equal(rows[1].classList.contains("drag-rating-down"), false);
  assert.equal(tiers[0].classList.contains("drag-rating-destination"), false);
  assert.equal(tiers[1].classList.contains("drag-drop-before"), false);

  context.document.elementFromPoint = () => ({ closest() { return rows[4]; } });
  vm.runInContext(`
    dragController.slug = "b";
    dragController.title = "B";
    updateDragTargetAtPoint(100, 70);
  `, context);
  assert.equal(tiers[2].classList.contains("drag-rating-destination"), true);
  assert.equal(tiers[2].classList.contains("drag-drop-before"), false);
  assert.equal(rows[4].classList.contains("drag-rating-up"), true);
  assert.equal(rows[4].classList.contains("drag-over-bottom"), false);
  assert.match(ghost.innerHTML, /#5 · ★★★★.*was ★★★★★/s);
});
