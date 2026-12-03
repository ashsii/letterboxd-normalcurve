const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

const appSource = fs.readFileSync(require.resolve("../static/app.js"), "utf8");

test("manual-sort rows use only rating moves and single-film ranking at every viewport", () => {
  const list = { innerHTML: "" };
  const context = vm.createContext({
    window: {},
    URLSearchParams,
    document: {
      addEventListener() {},
      getElementById(id) { return id === "manualSortList" ? list : null; },
    },
  });
  vm.runInContext(appSource, context);
  vm.runInContext(`
    state.session = { normal_curve: { buckets: [], films: [{
      slug: "film", title: "Film", final_rank: 1, normal_rating: 5,
      normal_stars: "★★★★★", original_rating: 5,
    }] } };
    attachSortRowEvents = () => {};
    renderStep2List();
  `, context);
  assert.deepEqual(
    Array.from(list.innerHTML.matchAll(/data-action="([^"]+)"/g), (match) => match[1]),
    ["rating-up", "rating-down", "binary-rank"]
  );
  assert.match(list.innerHTML, /class="sort-row-ratings">\s*<div class="orig-rating-cell"[\s\S]*?<div class="normal-rating-cell"/);
  const styles = fs.readFileSync(require.resolve("../static/styles.css"), "utf8");
  assert.match(styles, /\.sort-list-legend \{[^}]*grid-template-columns: 82px minmax\(0, 1fr\) 130px 165px 170px/s);
  assert.match(styles, /\.sort-row \{[^}]*grid-template-columns: 82px minmax\(0, 1fr\) 130px 165px 170px/s);
  assert.match(styles, /\.sort-row-ratings \{\s*display: contents;/);
  assert.match(styles.split("@media (max-width: 960px) {")[0], /\.sort-row \.normal-rating-cell::before \{[^}]*content: "→";[^}]*color: var\(--text-muted\);/);
  assert.match(styles, /\.rank-input \{[^}]*appearance: textfield;/s);
  assert.match(styles, /\.rank-input::-webkit-inner-spin-button,\s*\.rank-input::-webkit-outer-spin-button \{[^}]*-webkit-appearance: none;/s);
  assert.match(styles, /@media \(max-width: 960px\) \{[\s\S]*?\.sort-row \{[^}]*"rank film controls controls"/);
  assert.match(styles, /@media \(max-width: 640px\) \{[\s\S]*?\.row-controls \.btn-label-text \{[^}]*display: none/);
  assert.match(styles, /@media \(max-width: 640px\) \{[\s\S]*?\.sort-row \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) minmax\(128px, max-content\);[^}]*"rank film ratings"\s*"rank film controls";/);
  assert.match(styles, /@media \(max-width: 640px\) \{[\s\S]*?\.sort-row-ratings \{[^}]*grid-area: ratings;[^}]*justify-content: center;/);
  assert.match(styles, /@media \(max-width: 640px\) \{[\s\S]*?\.row-controls \{[^}]*display: grid;[^}]*grid-template-columns: 2fr 2fr 1fr;[^}]*justify-self: stretch;[^}]*width: 100%;/);
  assert.match(styles, /@media \(max-width: 640px\) \{[\s\S]*?\.orig-rating-cell \.mobile-cell-label,\s*\.normal-rating-cell \.mobile-cell-label \{[^}]*display: none;/);
  assert.match(styles, /@media \(max-width: 640px\) \{[\s\S]*?\.sort-row \.normal-rating-cell::before \{[^}]*margin-right: 0;/);
  assert.match(styles, /@media \(max-width: 640px\) \{[\s\S]*?\.row-controls \.icon-btn \{[^}]*min-width: 0;[^}]*width: 100%;[^}]*height: 22px;/);
  assert.doesNotMatch(styles, /@media \(max-width: 440px\) \{\s*\.sort-row/);
});

test("tier move buttons keep the film at its prior screen position and retain focus", () => {
  for (const action of ["rating-up", "rating-down"]) {
    let scrollY = 0;
    let focused = false;
    let currentRow = {
      dataset: { slug: "film" },
      getBoundingClientRect() { return { top: 240 - scrollY }; },
    };
    const listeners = {};
    const list = {
      dataset: {},
      style: {},
      addEventListener(type, handler) { listeners[type] = handler; },
      querySelectorAll() { return [currentRow]; },
    };
    const context = vm.createContext({
      window: {
        innerHeight: 800,
        scrollY: 0,
        scrollBy(x, y) {
          assert.equal(x, 0);
          scrollY += y;
          this.scrollY = scrollY;
        },
      },
      document: { addEventListener() {}, documentElement: { scrollHeight: 2000 } },
      requestAnimationFrame() { return 1; },
      cancelAnimationFrame() {},
    });
    vm.runInContext(appSource, context);
    context.move = (slug, selectedAction) => {
      assert.equal(slug, "film");
      assert.equal(selectedAction, action);
      currentRow = {
        dataset: { slug },
        getBoundingClientRect() { return { top: 620 - scrollY }; },
        querySelector(selector) {
          assert.equal(selector, `[data-action="${action}"]`);
          return {
            focus(options) {
              assert.equal(options.preventScroll, true);
              focused = true;
            },
          };
        },
      };
    };
    vm.runInContext(
      "setupPointerDragAndScroll = () => {}; moveFilmByRatingTier = (slug, action) => move(slug, action);",
      context
    );
    context.list = list;
    vm.runInContext("attachSortRowEvents(list)", context);
    const button = {
      dataset: { slug: "film", action },
      closest(selector) {
        return selector === ".icon-btn" ? button : currentRow;
      },
    };
    listeners.click({
      target: button,
      stopPropagation() {},
    });
    assert.equal(scrollY, 380);
    assert.equal(currentRow.getBoundingClientRect().top, 240);
    assert.equal(focused, true);
  }
});

test("repeated tier moves reserve scroll room near the bottom and correct delayed layout shifts", () => {
  let documentTop = 240;
  let nextFrame;
  let focused = 0;
  const listeners = {};
  const list = {
    dataset: {},
    style: {},
    addEventListener(type, handler) { listeners[type] = handler; },
    querySelectorAll() { return [row]; },
  };
  const button = {
    dataset: { slug: "film", action: "rating-down" },
    closest(selector) { return selector === ".icon-btn" ? button : row; },
    focus({ preventScroll }) {
      assert.equal(preventScroll, true);
      focused += 1;
    },
  };
  let row = {
    dataset: { slug: "film" },
    getBoundingClientRect() { return { top: documentTop - context.window.scrollY }; },
    querySelector() { return button; },
  };
  const context = vm.createContext({
    window: {
      innerHeight: 800,
      scrollY: 0,
      scrollBy(_x, y) {
        const maxScroll = 1000 + Number.parseFloat(list.style.paddingBottom || 0) - this.innerHeight;
        this.scrollY = Math.min(maxScroll, Math.max(0, this.scrollY + y));
      },
    },
    document: {
      addEventListener() {},
      getElementById(id) { return id === "manualSortList" ? list : null; },
      documentElement: {
        get scrollHeight() { return 1000 + Number.parseFloat(list.style.paddingBottom || 0); },
      },
    },
    requestAnimationFrame(callback) { nextFrame = callback; return 1; },
    cancelAnimationFrame() { nextFrame = undefined; },
  });
  vm.runInContext(appSource, context);
  context.list = list;
  context.move = () => {
    documentTop += 560;
    row = {
      dataset: { slug: "film" },
      getBoundingClientRect() { return { top: documentTop - context.window.scrollY }; },
      querySelector() { return button; },
    };
  };
  vm.runInContext(`
    state.appMode = "full";
    setupPointerDragAndScroll = () => {};
    moveFilmByRatingTier = () => move();
    attachSortRowEvents(list);
  `, context);

  for (let i = 0; i < 2; i++) {
    listeners.click({ target: button, stopPropagation() {} });
    assert.equal(row.getBoundingClientRect().top, 240);
    assert.ok(Number.parseFloat(list.style.paddingBottom) > 0);
    if (i === 0) {
      documentTop += 40;
      nextFrame();
      assert.equal(row.getBoundingClientRect().top, 240);
    }
  }
  assert.equal(focused, 2);
  assert.equal(context.window.scrollY, documentTop - 240);
  vm.runInContext("clearSortFollowSpace()", context);
  assert.equal(list.style.paddingBottom, "");
});

test("rank jumps render the destination even when it falls past the current list limit", () => {
  const context = vm.createContext({
    window: {},
    document: { addEventListener() {} },
  });
  vm.runInContext(appSource, context);
  const films = Array.from({ length: 350 }, (_, i) => ({ slug: `film-${i}` }));
  context.films = films;
  vm.runInContext(`
    state.session = { normal_curve: { films } };
    renderAll = () => {};
    schedulePersistOrder = () => {};
    jumpFilmToExactRank("film-0", 340);
  `, context);
  assert.equal(vm.runInContext("state.step2RenderLimit", context), 340);
  assert.equal(films[339].slug, "film-0");
});

test("go to movie scrolls to a matching row beyond the initial render limit", () => {
  const films = Array.from({ length: 350 }, (_, i) => ({
    slug: `film-${i}`, title: i === 339 ? "The Target Movie" : `Film ${i}`, year: 2024,
  }));
  const actions = [];
  const row = {
    dataset: { slug: "film-339" },
    focus(options) { actions.push(["focus", options.preventScroll]); },
    scrollIntoView(options) { actions.push(["scroll", options.block]); },
  };
  const input = {
    value: "target movie",
    setCustomValidity(message) { this.validityMessage = message; },
    reportValidity() { actions.push(["invalid"]); },
    setAttribute(name, value) { this[name] = value; },
  };
  const suggestions = {
    innerHTML: "",
    classList: { toggle(name, hidden) { this.hidden = hidden; }, add() { this.hidden = true; } },
  };
  const context = vm.createContext({
    window: {},
    document: {
      addEventListener() {},
      getElementById(id) {
        if (id === "goToMovieInput") return input;
        if (id === "goToMovieSuggestions") return suggestions;
        if (id === "manualSortList") return { querySelectorAll: () => [row] };
        return null;
      },
    },
    films,
    actions,
  });
  vm.runInContext(appSource, context);
  vm.runInContext(`
    state.session = { normal_curve: { films } };
    renderStep2List = () => actions.push(["render", state.step2RenderLimit]);
    showGoToMovieSuggestions();
  `, context);
  assert.match(suggestions.innerHTML, /data-slug="film-339"/);
  assert.doesNotMatch(suggestions.innerHTML, /data-slug="film-0"/);
  assert.equal(suggestions.classList.hidden, false);
  assert.equal(input["aria-expanded"], "true");
  vm.runInContext(`
    goToMovie();
  `, context);
  assert.equal(vm.runInContext("state.step2RenderLimit", context), 340);
  assert.deepEqual(JSON.parse(JSON.stringify(actions)), [
    ["render", 340], ["focus", true], ["scroll", "center"],
  ]);
  assert.equal(row.tabIndex, -1);
  assert.equal(input.validityMessage, "");
  assert.equal(suggestions.classList.hidden, true);
  assert.equal(films[339].slug, "film-339");

  input.value = "missing";
  vm.runInContext("goToMovie()", context);
  assert.equal(input.validityMessage, "No movie found with that title.");
  assert.deepEqual(actions.at(-1), ["invalid"]);
  vm.runInContext("showGoToMovieSuggestions()", context);
  assert.equal(suggestions.classList.hidden, true);
});

test("the rating result button opens List Sorter at the newly rated movie", () => {
  const nodes = new Map();
  const actions = [];
  let init;
  let renderedLimit = 1;
  const rows = [
    { dataset: { slug: "same-title" } },
    {
      dataset: { slug: "new-movie" },
      focus({ preventScroll }) { actions.push(["focus", preventScroll]); },
      scrollIntoView({ block }) { actions.push(["scroll", block]); },
    },
  ];
  const context = vm.createContext({
    clearTimeout,
    window: { addEventListener() {} },
    document: {
      addEventListener(type, handler) {
        if (type === "DOMContentLoaded") init = handler;
      },
      querySelectorAll() { return []; },
      getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, {
          classList: { add() {}, toggle() {} },
          addEventListener(type, handler) { this[type] = handler; },
          querySelectorAll() { return rows.slice(0, renderedLimit); },
          setAttribute() {},
          setCustomValidity() {},
        });
        return nodes.get(id);
      },
    },
    renderRows(limit) { renderedLimit = limit; },
  });
  vm.runInContext(appSource, context);
  vm.runInContext(`
    state.activeStep = "step3";
    state.sortMode = "tournament";
    state.step2RenderLimit = 1;
    const newMovie = { slug: "new-movie", title: "Same Title", year: 2024 };
    state.session = { normal_curve: { films: [
      { slug: "same-title", title: "Same Title", year: 2020 },
      { ...newMovie },
    ] } };
    state.addMovie.result = { film: newMovie };
    loadSavedSessionsList = () => {};
    renderAll = () => renderStep2List();
    renderStep2List = () => renderRows(state.step2RenderLimit);
  `, context);

  init();
  nodes.get("switchToFullListFromResultBtn").click();

  assert.equal(vm.runInContext("state.appMode", context), "full");
  assert.equal(vm.runInContext("state.activeStep", context), "step2");
  assert.equal(vm.runInContext("state.sortMode", context), "list");
  assert.equal(renderedLimit, 2);
  assert.deepEqual(actions, [["focus", true], ["scroll", "center"]]);
});

test("consecutive rating buttons really move the same film across tiers", () => {
  const films = [5, 5, 4.5, 4.5, 4, 4].map((rating, i) => ({
    slug: `film-${i}`, normal_rating: rating, final_rank: i + 1,
  }));
  const context = vm.createContext({ window: {}, document: { addEventListener() {} }, films });
  vm.runInContext(appSource, context);
  vm.runInContext(`
    state.session = { normal_curve: { films } };
    const tierRatings = films.map((film) => film.normal_rating);
    renderAll = () => films.forEach((film, index) => {
      film.final_rank = index + 1;
      film.normal_rating = tierRatings[index];
    });
    schedulePersistOrder = () => {};
    moveFilmByRatingTier("film-0", "rating-down");
  `, context);
  assert.equal(films.find((film) => film.slug === "film-0").normal_rating, 4.5);
  vm.runInContext('moveFilmByRatingTier("film-0", "rating-down")', context);
  assert.equal(films.find((film) => film.slug === "film-0").normal_rating, 4);
  vm.runInContext('moveFilmByRatingTier("film-0", "rating-up")', context);
  assert.equal(films.find((film) => film.slug === "film-0").normal_rating, 4.5);
});
