const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

test("normal comparison rows have navigation actions and span eight columns", () => {
  const tbody = { innerHTML: "" };
  const context = vm.createContext({
    window: {},
    document: {
      addEventListener() {},
      getElementById(id) { return id === "normalTableBody" ? tbody : null; },
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  const film = {
    slug: "example",
    final_rank: 1,
    percentile: 100,
    letterboxd_uri: "https://letterboxd.com/film/example/",
    title: "Example",
    original_rating: 4,
    normal_stars: "★★★★",
    rating_delta: 0,
    continuous_normal_score: 4,
    z_score: 0,
  };
  context.films = [film, { ...film, final_rank: 2 }];

  vm.runInContext("state.step3RenderLimit = 1; renderNormalComparisonTable(films)", context);
  assert.equal((tbody.innerHTML.match(/<td(?:\s|>)/g) || []).length, 9);
  assert.match(tbody.innerHTML, /colspan="8"/);
  assert.match(tbody.innerHTML, /class="comparison-mobile-actions"/);
  assert.match(tbody.innerHTML, /data-action="find-in-list" data-slug="example"/);
  assert.match(tbody.innerHTML, /data-action="rate-vs-film" data-slug="example"/);
  assert.doesNotMatch(tbody.innerHTML, /Rank Change|colspan="9"|&sigma;/);

  vm.runInContext("renderNormalComparisonTable([])", context);
  assert.match(tbody.innerHTML, /<td colspan="8"[^>]*>No matching films found/);
  const page = fs.readFileSync(require.resolve("../static/index.html"), "utf8");
  assert.doesNotMatch(page, /<th>Z-Score<\/th>/);
  assert.match(page, /<th>Actions<\/th>/);
});

test("the changed ratings filter keeps new and unrated movies and respects title search", () => {
  const rendered = [];
  const context = vm.createContext({
    window: {},
    document: {
      addEventListener() {},
      getElementById() { return {}; },
      querySelector() { return {}; },
    },
    recordFilms(films) { rendered.push(Array.from(films, (film) => film.slug)); },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    state.session = { normal_curve: {
      stats: { mean_original: 3, mean_normal: 4 },
      films: [
        { slug: "new", title: "Space One", original_rating: 4, normal_rating: 4, is_added: true },
        { slug: "unrated", title: "Space Two", original_rating: null, normal_rating: 4 },
        { slug: "changed", title: "Ocean", original_rating: 3, normal_rating: 4 },
        { slug: "unchanged", title: "Space Three", original_rating: 4, normal_rating: 4 },
      ],
    } };
    renderNormalComparisonTable = recordFilms;
    state.step3OnlyChanged = true;
    renderStep3();
    state.step3Search = "space";
    renderStep3();
  `, context);

  assert.deepEqual(rendered, [["new", "unrated", "changed"], ["new", "unrated"]]);
});

test("comparison row actions open the exact film in List Sorter or Single Movie Rate", () => {
  const calls = [];
  const context = vm.createContext({ document: { addEventListener() {} }, window: {}, calls });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    state.appMode = "full";
    state.session = { normal_curve: { films: [{ slug: "target", title: "Target" }] } };
    switchStep = (step) => calls.push(["step", step]);
    setSortMode = (mode) => calls.push(["mode", mode]);
    scrollToMovie = (film) => calls.push(["scroll", film.slug]);
    startBinarySearchForFilm = (slug) => calls.push(["rate", slug]);
    renderBattleArena = () => calls.push(["render"]);
    showError = (message) => calls.push(["error", message]);
    openRankedFilm("target", "find-in-list");
    openRankedFilm("target", "rate-vs-film");
    openRankedFilm("missing", "find-in-list");
  `, context);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["step", "step2"], ["mode", "list"], ["scroll", "target"],
    ["step", "step2"], ["mode", "battle"], ["rate", "target"], ["render"],
    ["error", "This movie is no longer in the current list."],
  ]);
});
