const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const TournamentSort = require("../static/tournament.js");

test("randomized comparisons sort all films without changing the original list", () => {
  for (const size of [2, 3, 8, 15, 296]) {
    const slugs = Array.from({ length: size }, (_, i) => `film-${i}`);
    const draft = TournamentSort.start("cinephile", slugs, () => 0);
    assert.deepEqual(slugs, Array.from({ length: size }, (_, i) => `film-${i}`));
    assert.equal(TournamentSort.matches(draft, "cinephile", slugs), true);
    assert.equal(TournamentSort.matches(draft, "someone-else", slugs), false);
    assert.equal(TournamentSort.matches(draft, "cinephile", [...slugs].reverse()), false);

    while (TournamentSort.pair(draft)) {
      const remaining = TournamentSort.remaining(draft);
      assert.ok(remaining.minimum >= 1 && remaining.minimum <= remaining.maximum);
      assert.equal(remaining.current[0].left[0], TournamentSort.pair(draft)[0]);
      assert.equal(remaining.current[0].right[0], TournamentSort.pair(draft)[1]);
      assert.ok(remaining.future.every((round) => round.min <= round.max));
      const restored = JSON.parse(JSON.stringify(draft));
      const [left, right] = TournamentSort.pair(restored);
      TournamentSort.choose(restored, Number(left.slice(5)) < Number(right.slice(5)) ? left : right);
      const after = TournamentSort.remaining(restored);
      assert.ok(after.minimum <= remaining.minimum);
      assert.ok(after.maximum <= remaining.maximum);
      Object.assign(draft, restored);
    }
    assert.deepEqual(draft.lists[0], slugs);
    assert.ok(draft.comparisons <= size * Math.ceil(Math.log2(size)));
    assert.deepEqual(draft.sourceSlugs, slugs);
    assert.equal(TournamentSort.remaining(draft).maximum, 0);
  }
});

test("invalid choices do not advance the tournament", () => {
  const draft = TournamentSort.start("cinephile", ["a", "b"], () => 0);
  assert.throws(() => TournamentSort.choose(draft, "missing"), /Invalid tournament choice/);
  assert.equal(draft.comparisons, 0);
});

test("Back reverses every choice to the start, including after completion and reload", () => {
  const slugs = Array.from({ length: 9 }, (_, i) => `film-${i}`);
  const draft = TournamentSort.start("cinephile", slugs, () => 0);
  const initialPair = TournamentSort.pair(draft);
  while (TournamentSort.pair(draft)) {
    TournamentSort.choose(draft, TournamentSort.pair(draft)[0]);
  }
  const saved = JSON.parse(JSON.stringify(draft));
  const count = saved.history.length;
  assert.equal(saved.lists.length, 1);
  for (let i = 0; i < count; i++) {
    assert.equal(TournamentSort.undo(saved), true);
  }
  assert.deepEqual(TournamentSort.pair(saved), initialPair);
  assert.equal(saved.comparisons, 0);
  assert.equal(TournamentSort.undo(saved), false);
  TournamentSort.choose(saved, TournamentSort.pair(saved)[1]);
  assert.equal(saved.history.length, 1);
});

test("saved tournament warnings distinguish another user from a changed film list", () => {
  const storage = new Map();
  const warnings = [];
  const slugs = ["a", "b", "c"];
  const context = vm.createContext({
    TournamentSort,
    document: { addEventListener() {} },
    window: {
      localStorage: {
        getItem(key) { return storage.get(key) || null; },
        setItem(key, value) { storage.set(key, value); },
      },
    },
    warnings,
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    showTournamentError = (message) => warnings.push(message);
    state.session = {
      username: "cinephile",
      normal_curve: { films: [{ slug: "a" }, { slug: "b" }, { slug: "c" }] },
    };
  `, context);
  const key = "ltrbx_tournament_v1_cinephile";
  storage.set(key, JSON.stringify(TournamentSort.start("another-user", slugs, () => 0)));
  vm.runInContext("loadTournamentDraft()", context);
  assert.match(warnings.pop(), /different Letterboxd user/);
  assert.equal(vm.runInContext("state.tournament", context), null);

  storage.set(key, JSON.stringify(TournamentSort.start("cinephile", ["a", "c", "b"], () => 0)));
  vm.runInContext("loadTournamentDraft()", context);
  assert.match(warnings.pop(), /film list has changed/);
  assert.equal(vm.runInContext("state.tournament", context), null);

  storage.set(key, JSON.stringify(TournamentSort.start("cinephile", slugs, () => 0)));
  vm.runInContext("loadTournamentDraft()", context);
  assert.equal(warnings.length, 0);
  assert.equal(vm.runInContext("state.tournament.username", context), "cinephile");
});

test("tournament errors appear locally and expire after a short delay", () => {
  const classes = new Set(["hidden"]);
  const notice = {
    textContent: "",
    classList: {
      toggle(name, hidden) { if (hidden) classes.add(name); else classes.delete(name); },
    },
  };
  const globalBanner = { textContent: "" };
  let timeout;
  const context = vm.createContext({
    window: {},
    document: {
      addEventListener() {},
      getElementById(id) { return id === "tournamentNotice" ? notice : globalBanner; },
    },
    setTimeout(callback, delay) {
      timeout = callback;
      assert.equal(delay, 4500);
      return 1;
    },
    clearTimeout() { timeout = undefined; },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext('showTournamentError("The movie list changed. Discard this tournament and start again.")', context);
  assert.match(notice.textContent, /movie list changed/);
  assert.equal(classes.has("hidden"), false);
  assert.equal(globalBanner.textContent, "");
  timeout();
  assert.equal(classes.has("hidden"), true);
  assert.equal(notice.textContent, "");
});

test("the app saves only a completed tournament and applies the server response", async () => {
  const calls = [];
  const removed = [];
  const button = { disabled: false };
  const session = {
    username: "cinephile",
    normal_curve: { films: [{ slug: "a" }, { slug: "b" }, { slug: "c" }] },
    settings: { include_unrated: true, mean: 2.75, bias: 0, std_dev: 1, comparisons_done: 2 },
  };
  const context = vm.createContext({
    TournamentSort,
    document: {
      addEventListener() {},
      getElementById(id) { return id === "tournamentApplyBtn" ? button : null; },
    },
    window: { localStorage: { removeItem(key) { removed.push(key); } } },
    fetch: async (_path, options) => {
      calls.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ session: { ...session, saved: true } }) };
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  context.session = session;
  vm.runInContext("state.session = session; state.tournament = TournamentSort.start('cinephile', ['a', 'b', 'c'], () => 0); applySession = (value) => { state.session = value; }; renderTournament = () => {}; showTournamentError = () => {};", context);

  await vm.runInContext("applyTournament()", context);
  assert.equal(calls.length, 0);
  const draft = vm.runInContext("state.tournament", context);
  while (TournamentSort.pair(draft)) TournamentSort.choose(draft, TournamentSort.pair(draft)[0]);
  await vm.runInContext("applyTournament()", context);

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].ordered_slugs, draft.lists[0]);
  assert.equal(calls[0].comparisons_done, 2 + draft.comparisons);
  assert.deepEqual(removed, ["ltrbx_tournament_v1_cinephile"]);
  assert.equal(vm.runInContext("state.session.saved", context), true);
  assert.equal(vm.runInContext("state.tournament", context), null);
  assert.deepEqual(
    Array.from(vm.runInContext("state.tournamentApplied.slugs", context)),
    session.normal_curve.films.map((film) => film.slug)
  );
});

test("completed tournament previews the entire draft order, then the saved server order", async () => {
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) {
      const classes = new Set(["hidden"]);
      nodes.set(id, {
        classList: {
          toggle(name, force) { if (force) classes.add(name); else classes.delete(name); },
          remove(name) { classes.delete(name); },
          contains(name) { return classes.has(name); },
        },
        textContent: "",
        innerHTML: "",
        disabled: false,
        style: {},
      });
    }
    return nodes.get(id);
  }
  const session = {
    username: "cinephile",
    normal_curve: {
      films: [
        { slug: "a", title: "<Alien>", year: 1979 },
        { slug: "b", title: "Blade Runner", year: 1982 },
        { slug: "c", title: "Casablanca", year: 1942 },
      ],
    },
    settings: { include_unrated: false, mean: 2.75, bias: 0, std_dev: 1 },
  };
  const context = vm.createContext({
    TournamentSort,
    URLSearchParams,
    clearTimeout() {},
    document: { addEventListener() {}, getElementById: node },
    window: { localStorage: { removeItem() {} } },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        session: { ...session, normal_curve: { films: [...session.normal_curve.films].reverse() } },
      }),
    }),
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  context.session = session;
  vm.runInContext(`
    state.session = session;
    state.tournament = TournamentSort.start("cinephile", ["a", "b", "c"], () => 0);
    applySession = (value) => { state.session = value; };
  `, context);
  const draft = vm.runInContext("state.tournament", context);
  while (TournamentSort.pair(draft)) TournamentSort.choose(draft, TournamentSort.pair(draft)[0]);
  vm.runInContext("renderTournament()", context);
  assert.equal(node("tournamentOrderPreview").classList.contains("hidden"), false);
  assert.equal(node("tournamentOrderPreviewHeading").textContent, "Proposed ranking");
  assert.match(node("tournamentOrderPreviewList").innerHTML, /#1.*#2.*#3/s);
  assert.match(node("tournamentOrderPreviewList").innerHTML, /&lt;Alien&gt;/);
  assert.doesNotMatch(node("tournamentOrderPreviewList").innerHTML, /<Alien>/);
  assert.equal(node("tournamentApplyBtn").classList.contains("hidden"), false);
  assert.deepEqual(session.normal_curve.films.map((film) => film.slug), ["a", "b", "c"]);

  TournamentSort.undo(draft);
  vm.runInContext("renderTournament()", context);
  assert.equal(node("tournamentOrderPreview").classList.contains("hidden"), true);
  while (TournamentSort.pair(draft)) TournamentSort.choose(draft, TournamentSort.pair(draft)[0]);
  await vm.runInContext("applyTournament()", context);
  assert.equal(node("tournamentStatusHeading").textContent, "Tournament saved");
  assert.equal(node("tournamentOrderPreviewHeading").textContent, "Saved ranking");
  assert.match(node("tournamentOrderPreviewList").innerHTML, /#1.*Casablanca.*#2.*Blade Runner.*#3.*&lt;Alien&gt;/s);
  assert.equal(node("tournamentApplyBtn").classList.contains("hidden"), true);
  assert.equal(node("tournamentStartBtn").textContent, "Start New Tournament");
});
