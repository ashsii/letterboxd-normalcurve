const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

test("binary Back restores each previous comparison without moving the list", () => {
  const select = { value: "" };
  const randomMath = Object.create(Math);
  randomMath.random = () => 0.875;
  const context = vm.createContext({
    Math: randomMath,
    window: {},
    document: {
      addEventListener() {},
      getElementById(id) { return id === "binaryTargetFilmSelect" ? select : null; },
    },
  });

  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  const films = Array.from({ length: 8 }, (_, i) => ({ slug: `film-${i}` }));
  context.films = films;
  vm.runInContext(
    "state.session = { normal_curve: { films }, settings: { comparisons_done: 0 } }; renderBattleArena = () => {}; startBinarySearchForFilm('film-0');",
    context
  );
  const initial = vm.runInContext("({ ...state.battle.binaryState })", context);
  assert.equal(initial.mid, 6);
  assert.equal(initial.maxSteps, 4);
  vm.runInContext("handleBattleChoice(state.battle.leftSlug)", context);
  assert.equal(vm.runInContext("state.battle.binaryState.mid", context), 2);
  vm.runInContext("handleBattleChoice(state.battle.leftSlug)", context);
  assert.equal(vm.runInContext("state.battle.history.length", context), 2);
  vm.runInContext("undoBattleChoice(); undoBattleChoice()", context);
  assert.deepEqual(
    JSON.parse(JSON.stringify(vm.runInContext("state.battle.binaryState", context))),
    JSON.parse(JSON.stringify(initial))
  );
  assert.equal(vm.runInContext("state.battle.rightSlug", context), films[initial.mid + 1].slug);
  assert.deepEqual(films.map((film) => film.slug), Array.from({ length: 8 }, (_, i) => `film-${i}`));
  assert.equal(vm.runInContext("state.battle.history.length", context), 0);
});

test("opening Single Movie Rate picks a random film and keeps an unfinished comparison", () => {
  const select = { value: "a" };
  const randomMath = Object.create(Math);
  randomMath.random = () => 0.75;
  const context = vm.createContext({
    Math: randomMath,
    window: {},
    document: {
      addEventListener() {},
      getElementById(id) { return id === "binaryTargetFilmSelect" ? select : null; },
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  context.films = ["a", "b", "c", "d"].map((slug) => ({ slug }));
  vm.runInContext(`
    state.session = { normal_curve: { films } };
    ensureBattlePair();
  `, context);
  assert.equal(vm.runInContext("state.battle.binaryState.targetSlug", context), "d");
  assert.equal(select.value, "d");
  vm.runInContext("ensureBattlePair()", context);
  assert.equal(vm.runInContext("state.battle.binaryState.targetSlug", context), "d");
  assert.equal(select.value, "d");
});

test("completing Single Movie Rate immediately starts a different random film", () => {
  const select = { value: "" };
  const randomMath = Object.create(Math);
  randomMath.random = () => 0;
  const context = vm.createContext({
    Math: randomMath,
    window: {},
    document: {
      addEventListener() {},
      getElementById(id) { return id === "binaryTargetFilmSelect" ? select : null; },
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  context.films = ["a", "b", "c"].map((slug) => ({
    slug, title: slug.toUpperCase(), normal_rating: 4, normal_stars: "★★★★",
  }));
  vm.runInContext(`
    state.session = { normal_curve: { films }, settings: { comparisons_done: 0 } };
    recomputeNormalCurveClientSide = () => {};
    populateBinaryTargetSelect = () => {};
    renderAll = () => {};
    schedulePersistOrder = () => {};
    startBinarySearchForFilm("b");
    handleBattleChoice("b");
  `, context);
  assert.equal(vm.runInContext("state.battle.binaryState.targetSlug", context), "a");
  assert.equal(select.value, "a");
  assert.match(vm.runInContext("state.battle.lastPlacedMessage", context), /Placed "B" at #1/);
  assert.equal(vm.runInContext("state.battle.history.length", context), 0);
  assert.equal(vm.runInContext("state.session.settings.comparisons_done", context), 1);
  assert.deepEqual(Array.from(vm.runInContext("state.session.normal_curve.films", context), (film) => film.slug), ["b", "a", "c"]);
});

test("Add Movie begins with a random benchmark, then searches the remaining half", () => {
  const randomMath = Object.create(Math);
  randomMath.random = () => 0.875;
  const context = vm.createContext({
    Math: randomMath,
    window: {},
    document: { addEventListener() {} },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  const films = Array.from({ length: 8 }, (_, i) => ({
    slug: `film-${i}`,
    normal_rating: 3,
    normal_stars: "★★★",
  }));
  context.films = films;
  vm.runInContext(`
    state.session = { normal_curve: { films }, settings: { comparisons_done: 0 } };
    recomputeNormalCurveClientSide = () => {};
    renderAddMovieMode = () => {};
    beginAddMovieBinarySearch({ slug: "new-film", title: "New Film" });
  `, context);
  const initial = JSON.parse(JSON.stringify(vm.runInContext("state.addMovie.binary", context)));
  assert.equal(initial.mid, 7);
  assert.equal(initial.others[initial.mid].slug, "film-7");
  assert.equal(initial.maxSteps, 5);
  vm.runInContext("handleAddMovieBinaryPick(true)", context);
  assert.equal(vm.runInContext("state.addMovie.binary.mid", context), 3);
  vm.runInContext("undoAddMovieBinaryStep()", context);
  assert.equal(vm.runInContext("state.addMovie.binary.mid", context), 7);
  assert.equal(vm.runInContext("state.addMovie.binary.history.length", context), 0);
});

test("redoing an Add Movie result replaces its ranking without duplicating the film", () => {
  const context = vm.createContext({
    window: {},
    document: { addEventListener() {} },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    state.session = {
      normal_curve: { films: [
        { slug: "original", title: "Original", normal_rating: 3, normal_stars: "★★★", original_rating: 3 },
      ] },
      settings: { comparisons_done: 0 },
    };
    recomputeNormalCurveClientSide = () => {};
    renderAddMovieMode = () => {};
    renderAll = () => {};
    populateBinaryTargetSelect = () => {};
    schedulePersistOrder = () => {};
    beginAddMovieBinarySearch({ slug: "new-film", title: "New Film", normal_rating: 3, normal_stars: "★★★" });
    handleAddMovieBinaryPick(true);
  `, context);
  assert.equal(vm.runInContext("state.addMovie.result.finalRank", context), 1);
  vm.runInContext("redoAddMovieRating()", context);
  assert.equal(vm.runInContext("state.addMovie.result", context), null);
  assert.equal(vm.runInContext("state.addMovie.binary.others.length", context), 1);
  assert.equal(vm.runInContext("state.addMovie.binary.others[0].slug", context), "original");
  vm.runInContext("handleAddMovieBinaryPick(false)", context);
  assert.equal(vm.runInContext("state.addMovie.result.finalRank", context), 2);
  assert.equal(vm.runInContext(
    'state.session.normal_curve.films.filter((film) => film.slug === "new-film").length',
    context
  ), 1);
});

test("Add Movie result links the title to the matched Letterboxd film", () => {
  const nodes = new Map();
  const context = vm.createContext({
    URLSearchParams,
    window: {},
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!nodes.has(id)) {
          nodes.set(id, { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} });
        }
        return nodes.get(id);
      },
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    state.session = { normal_curve: { films: [] }, settings: { mean: 3, bias: 0, std_dev: 1 } };
    populateBinaryTargetSelect = () => {};
    renderAll = renderAddMovieMode;
    schedulePersistOrder = () => {};
    beginAddMovieBinarySearch({
      slug: "title",
      title: "Title & Co.",
      year: 2024,
      letterboxd_uri: "https://letterboxd.com/film/title-2024/",
    });
  `, context);

  const verdict = nodes.get("addResultVerdict");
  assert.match(verdict.innerHTML, /<h3 class="verdict-title"><a href="https:\/\/letterboxd\.com\/film\/title-2024\/" target="_blank" rel="noopener noreferrer">Title &amp; Co\. <span class="muted-meta">\(2024\)<\/span><\/a><\/h3>/);

  vm.runInContext(`
    state.addMovie.result.film.letterboxd_uri = "https://letterboxd.com/";
    renderAddMovieMode();
  `, context);
  assert.match(verdict.innerHTML, /<h3 class="verdict-title">Title &amp; Co\. <span class="muted-meta">\(2024\)<\/span><\/h3>/);
});

test("Redo This Movie waits until the current result has finished saving", () => {
  const redoButton = { disabled: false };
  const context = vm.createContext({
    window: {},
    document: {
      addEventListener() {},
      getElementById(id) { return id === "redoAddMovieBtn" ? redoButton : null; },
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext('setSaveStatus("Saving...")', context);
  assert.equal(redoButton.disabled, true);
  vm.runInContext('setSaveStatus("Saved Ordered List on Server")', context);
  assert.equal(redoButton.disabled, false);
  vm.runInContext('setSaveStatus("Save Error")', context);
  assert.equal(redoButton.disabled, false);
});

test("film count and Reset Order appear only in List Sorter", () => {
  const makeElement = () => {
    const classes = new Set();
    return {
      classList: {
        toggle(name, enabled) {
          if (enabled) classes.add(name);
          else classes.delete(name);
        },
        contains(name) { return classes.has(name); },
      },
    };
  };
  const nodes = new Map(
    ["listSortSubpanel", "battleSortSubpanel", "tournamentSortSubpanel", "step2WorkspaceActions", "tournamentNotice"]
      .map((id) => [id, makeElement()])
  );
  const tabs = ["list", "tournament", "battle"].map((sortmode) => ({
    dataset: { sortmode },
    ...makeElement(),
  }));
  const context = vm.createContext({
    window: {},
    clearTimeout() {},
    document: {
      addEventListener() {},
      getElementById(id) { return nodes.get(id); },
      querySelectorAll() { return tabs; },
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);

  for (const mode of ["battle", "tournament", "list"]) {
    vm.runInContext(`setSortMode("${mode}")`, context);
    assert.equal(nodes.get("step2WorkspaceActions").classList.contains("hidden"), mode !== "list");
    for (const panel of ["list", "battle", "tournament"]) {
      assert.equal(
        nodes.get(`${panel}SortSubpanel`).classList.contains("hidden"),
        panel !== mode
      );
    }
    for (const tab of tabs) {
      assert.equal(tab.classList.contains("active"), tab.dataset.sortmode === mode);
    }
  }
});
