const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

test("client matches original Gaussian buckets and favors better films with bias", () => {
  const context = vm.createContext({ document: { addEventListener() {} }, window: {} });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  assert.equal(vm.runInContext("DEFAULT_SPREAD", context), 1);
  assert.doesNotThrow(() => vm.runInContext("validateCurveSettings(2.75, 3, 1)", context));
  assert.throws(
    () => vm.runInContext("validateCurveSettings(2.75, 3.1, 1)", context),
    /bias 0–3/
  );
  for (const [mean, bias, spread, counts, median] of [
    [2.75, 0, 1, [5, 13, 27, 45, 58, 59, 45, 27, 13, 5], 2.75],
    [2.75, 1, 1, [1, 4, 12, 29, 51, 65, 61, 43, 22, 9], 3.16],
    [3.5, 2, 1.6, [0, 0, 1, 3, 10, 26, 51, 71, 73, 62], 4.53],
  ]) {
    vm.runInContext(`
      state.session = {
        settings: { mean: ${mean}, bias: ${bias}, std_dev: ${spread} },
        normal_curve: { films: Array.from({ length: 297 }, (_, i) => ({
          slug: String(i), original_rating: 3,
        })) },
      };
      recomputeNormalCurveClientSide();
    `, context);
    const curve = vm.runInContext("state.session.normal_curve", context);
    const buckets = curve.buckets;
    const weights = buckets.map(({ rating }) => {
      const gaussian = Math.exp(-0.5 * ((rating - mean) / spread) ** 2);
      return bias === 0 ? gaussian : gaussian / (1 + Math.exp(-bias * (rating - mean)));
    });
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    buckets.forEach((bucket, index) => {
      assert.equal(bucket.probability_pct, Number((weights[index] / total * 100).toFixed(2)));
    });
    assert.equal(buckets.reduce((sum, bucket) => sum + bucket.normal_count, 0), 297);
    assert.deepEqual(Array.from(buckets, (bucket) => bucket.normal_count), counts);
    assert.equal(curve.films[148].continuous_normal_score, median);
    if (bias) assert.ok(buckets[7].normal_count > buckets[2].normal_count);
  }
});

test("both distribution charts overlay the target bucket curve", () => {
  const nodes = new Map();
  const getNode = (id) => {
    if (!nodes.has(id)) {
      nodes.set(id, {
        classList: { toggle() {}, add() {}, remove() {} },
        innerHTML: "",
        textContent: "",
        dataset: {},
      });
    }
    return nodes.get(id);
  };
  const context = vm.createContext({
    document: {
      addEventListener() {},
      getElementById: getNode,
      querySelector: () => getNode("bucketAllocationBody"),
    },
    window: {},
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  context.buckets = [1, 2, 4, 7, 9, 10, 9, 7, 4, 1].map((count, index) => ({
    rating: (index + 1) / 2, label: String(index), original_count: index === 0 ? 20 : 0,
    normal_count: count, probability_pct: 10,
  }));
  vm.runInContext(`
    state.session = {
      username: "viewer",
      normal_curve: {
        buckets, parameters: { mean: 2.75, bias: 0, std_dev: 1 },
        films: [{ slug: "first" }], total_films: 1,
        stats: { mean_original: null, mean_normal: null,
          upgraded_count: 0, downgraded_count: 0, unchanged_count: 0 },
      },
    };
    renderNormalComparisonTable = () => {};
    renderAddMovieMode();
    renderStep3();
  `, context);
  const setup = getNode("profileSetupChart").innerHTML;
  const full = getNode("normalCurveChart").innerHTML;
  for (const chart of [setup, full]) {
    assert.match(chart, /<svg class="normal-target-curve"[^>]*aria-hidden="true"/);
    const path = chart.match(/<path d="([^"]+)"/)?.[1];
    assert.ok(path);
    const points = Array.from(path.matchAll(/[ML] (\d+) (-?[\d.]+)/g), ([, x, y]) => ({
      x: Number(x), y: Number(y),
    }));
    assert.equal(points.length, 101);
    assert.equal(points[0].x, 0);
    assert.equal(points.at(-1).x, 1000);
    assert.ok(points[50].y < points[10].y);
    assert.ok(points[50].y < points[90].y);
    assert.ok(Math.abs(points[50].y - points[49].y) < 0.2);
    assert.ok(Math.abs(points[50].y - points[51].y) < 0.2);
    const targetTotal = context.buckets.reduce((sum, bucket) => sum + bucket.normal_count, 0);
    const gaussianTotal = context.buckets.reduce(
      (sum, bucket) => sum + Math.exp(-0.5 * ((bucket.rating - 2.75) ** 2)), 0
    );
    assert.ok(Math.abs(points[50].y - (140 - targetTotal / gaussianTotal / 20 * 140)) < 0.01);
    assert.equal((chart.match(/class="normal-col"/g) || []).length, 10);
  }
  assert.equal(setup, full);
  vm.runInContext(`
    state.session.normal_curve.parameters = { mean: 2.75, bias: 1, std_dev: 1 };
    renderStep3();
  `, context);
  const styles = fs.readFileSync(require.resolve("../static/styles.css"), "utf8");
  assert.match(styles, /\.normal-target-curve \{[^}]*position: absolute;[^}]*height: 140px;[^}]*pointer-events: none;/s);
  assert.match(styles, /\.normal-target-curve path \{[^}]*stroke: var\(--lb-green\);[^}]*opacity: 0\.3;/s);
  assert.match(styles, /@media \(max-width: 640px\) \{[\s\S]*?\.normal-target-curve \{[^}]*bottom: calc\(14px \+ 0\.93rem\);/);
});

test("unrated checkboxes sync saved preference and restore it on failure", async () => {
  const nodes = new Map();
  for (const id of ["desktopUnratedOption", "mobileUnratedOption"]) {
    const classes = new Set(["hidden"]);
    nodes.set(id, { classList: {
      toggle(name, hidden) { if (hidden) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    } });
  }
  for (const id of ["desktopIncludeUnrated", "mobileIncludeUnrated"]) {
    nodes.set(id, { checked: false, disabled: false });
  }
  const requests = [];
  const context = vm.createContext({
    document: { addEventListener() {}, getElementById: (id) => nodes.get(id) },
    window: {},
    fetch: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ session: {
        username: "viewer", unrated_films_count: 2,
        settings: { include_unrated: false },
        normal_curve: { films: [], buckets: [] },
      } }) };
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    state.session = {
      username: "viewer", unrated_films_count: 2,
      settings: { include_unrated: true, mean: 2.75, bias: 0, std_dev: 1.2 },
      normal_curve: { films: [{ slug: "first" }, { slug: "second" }], buckets: [] },
    };
    showError = () => {};
    setSaveStatus = () => {};
    applySession = (session) => { state.session = session; updateUnratedOptions(session); };
    updateUnratedOptions(state.session);
  `, context);
  assert.equal(nodes.get("desktopIncludeUnrated").checked, true);
  assert.equal(nodes.get("mobileIncludeUnrated").checked, true);
  assert.equal(nodes.get("desktopUnratedOption").classList.contains("hidden"), false);
  await vm.runInContext("changeIncludeUnrated(false)", context);
  assert.deepEqual(requests[0].ordered_slugs, ["first", "second"]);
  assert.equal(requests[0].include_unrated, false);
  assert.equal(nodes.get("desktopIncludeUnrated").checked, false);
  assert.equal(nodes.get("mobileIncludeUnrated").checked, false);

  context.fetch = async () => ({ ok: false, json: async () => ({ error: "Save failed" }) });
  const errors = [];
  context.errors = errors;
  vm.runInContext("showError = (message) => errors.push(message)", context);
  await vm.runInContext("changeIncludeUnrated(true)", context);
  assert.equal(nodes.get("desktopIncludeUnrated").checked, false);
  assert.equal(nodes.get("mobileIncludeUnrated").checked, false);
  assert.equal(nodes.get("desktopIncludeUnrated").disabled, false);
  assert.deepEqual(errors, [null, "Save failed"]);
});

test("mobile unrated checkbox shares the saved profiles row", () => {
  const html = fs.readFileSync(require.resolve("../static/index.html"), "utf8");
  const styles = fs.readFileSync(require.resolve("../static/styles.css"), "utf8");
  assert.match(html, /<\/form>\s*<label class="toggle-switch unrated-option mobile-unrated-option hidden" id="mobileUnratedOption">/);
  const mobileStyles = styles.split("@media (max-width: 640px) {")[1];
  assert.match(mobileStyles, /\.lookup-form \{[^}]*flex: 0 0 100%;[^}]*width: 100%;[^}]*order: 0;/s);
  assert.match(mobileStyles, /\.topbar-right \.saved-sessions \{[^}]*order: 1;[^}]*flex: 1 1 0;/s);
  assert.match(mobileStyles, /\.mobile-unrated-option:not\(\.hidden\) \{[^}]*order: 2;[^}]*margin-left: auto;/s);
});

test("outdated profile data is rejected before changing the page", () => {
  const context = vm.createContext({ document: { addEventListener() {} }, window: {} });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  context.legacySession = {
    username: "viewer",
    unrated_films_count: 1,
    bell_curve: { films: [], buckets: [] },
  };
  assert.throws(
    () => vm.runInContext("applySession(legacySession)", context),
    /outdated format/
  );
  assert.equal(vm.runInContext("state.session", context), null);
  assert.throws(
    () => vm.runInContext("completeLookupSession(legacySession)", context),
    /outdated format/
  );
  assert.equal(vm.runInContext("state.session", context), null);
});

test("standard curve reset updates center, bias, spread, and saved session", () => {
  const nodes = new Map(["meanSlider", "meanValueDisplay", "biasSlider", "biasValueDisplay", "stdSlider", "stdValueDisplay"]
    .map((id) => [id, { value: "", textContent: "" }]));
  const calls = [];
  const context = vm.createContext({
    document: { addEventListener() {}, getElementById: (id) => nodes.get(id) },
    window: {},
    calls,
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    state.session = { settings: { mean: 3.25, bias: 1.5, std_dev: 0.8 } };
    renderAll = () => calls.push("render");
    schedulePersistOrder = () => calls.push("save");
    resetToStandardCurve();
  `, context);
  assert.equal(vm.runInContext("state.session.settings.mean", context), 2.75);
  assert.equal(vm.runInContext("state.session.settings.bias", context), 0);
  assert.equal(vm.runInContext("state.session.settings.std_dev", context), 1);
  assert.equal(nodes.get("meanSlider").value, "2.75");
  assert.equal(nodes.get("biasSlider").value, "0.0");
  assert.equal(nodes.get("stdSlider").value, "1.00");
  assert.equal(nodes.get("stdValueDisplay").textContent, "1.00★");
  assert.deepEqual(calls, ["render", "save"]);
});

test("double-clicking a curve slider resets only that setting and saves it", () => {
  const nodes = new Map();
  const getNode = (id) => {
    if (!nodes.has(id)) {
      const listeners = new Map();
      nodes.set(id, {
        value: "",
        textContent: "",
        classList: { add() {} },
        addEventListener(type, callback) { listeners.set(type, callback); },
        dispatchEvent(event) { listeners.get(event.type)?.({ target: this }); },
      });
    }
    return nodes.get(id);
  };
  let onReady;
  const calls = [];
  const context = vm.createContext({
    document: {
      addEventListener(_type, callback) { onReady = callback; },
      getElementById: getNode,
      querySelectorAll: () => [],
    },
    window: { addEventListener() {}, localStorage: { getItem: () => null } },
    Event: class { constructor(type) { this.type = type; } },
    calls,
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    renderAll = () => calls.push("render");
    schedulePersistOrder = () => calls.push("save");
  `, context);
  onReady();

  const initial = { mean: 3.25, bias: 2, std_dev: 1.4 };
  for (const [sliderId, setting, expected, displayId, label] of [
    ["meanSlider", "mean", 2.75, "meanValueDisplay", "2.75★"],
    ["biasSlider", "bias", 0, "biasValueDisplay", "0.0"],
    ["stdSlider", "std_dev", 1, "stdValueDisplay", "1.00★"],
  ]) {
    vm.runInContext(`state.session = { settings: ${JSON.stringify(initial)} }`, context);
    getNode("meanSlider").value = String(initial.mean);
    getNode("biasSlider").value = String(initial.bias);
    getNode("stdSlider").value = String(initial.std_dev);
    calls.length = 0;

    getNode(sliderId).dispatchEvent({ type: "dblclick" });

    assert.deepEqual(
      JSON.parse(JSON.stringify(vm.runInContext("state.session.settings", context))),
      { ...initial, [setting]: expected }
    );
    assert.equal(getNode(sliderId).value, String(expected));
    assert.equal(getNode(displayId).textContent, label);
    for (const [otherId, otherSetting] of [
      ["meanSlider", "mean"], ["biasSlider", "bias"], ["stdSlider", "std_dev"],
    ]) {
      if (otherId !== sliderId) assert.equal(getNode(otherId).value, String(initial[otherSetting]));
    }
    assert.deepEqual(calls, ["render", "save"]);
  }
});

test("saving a reweighted curve persists all three controls", async () => {
  const pending = [];
  const requests = [];
  const context = vm.createContext({
    document: { addEventListener() {}, getElementById: () => null },
    window: {},
    setTimeout(callback) { pending.push(callback); return pending.length; },
    fetch: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({}) };
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    recordLocalSavedProfile = () => {};
    state.session = {
      username: "viewer",
      settings: { mean: 3, bias: 1.2, std_dev: 0.85, include_unrated: true },
      normal_curve: { films: [{ slug: "movie" }] },
    };
    schedulePersistOrder();
  `, context);
  await pending[0]();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].mean, 3);
  assert.equal(requests[0].bias, 1.2);
  assert.equal(requests[0].std_dev, 0.85);
  assert.deepEqual(requests[0].ordered_slugs, ["movie"]);
  assert.equal("alpha" in requests[0], false);
});

test("reset and tournament confirmations use the styled app dialog", async () => {
  const source = fs.readFileSync(require.resolve("../static/app.js"), "utf8");
  const html = fs.readFileSync(require.resolve("../static/index.html"), "utf8");
  assert.doesNotMatch(source, /window\.confirm\s*\(/);
  assert.match(html, /<dialog id="confirmDialog" class="app-dialog"/);
  assert.doesNotMatch(html, /id="unratedDialog"/);

  const nodes = new Map([
    ["confirmDialogTitle", { textContent: "" }],
    ["confirmDialogMessage", { textContent: "" }],
    ["confirmDialogAction", { textContent: "" }],
  ]);
  const dialog = {
    returnValue: "",
    showModal() { this.open = true; },
    addEventListener(event, callback) {
      assert.equal(event, "close");
      this.onClose = callback;
    },
    close(value) {
      if (value !== undefined) this.returnValue = value;
      this.open = false;
      this.onClose();
    },
  };
  nodes.set("confirmDialog", dialog);
  const context = vm.createContext({
    document: { addEventListener() {}, getElementById: (id) => nodes.get(id) },
    window: {},
  });
  vm.runInContext(source, context);

  const reset = vm.runInContext(
    'confirmAction("Reset manual order?", "Return to Letterboxd rating sort?", "Reset order")',
    context
  );
  assert.equal(dialog.open, true);
  assert.equal(nodes.get("confirmDialogTitle").textContent, "Reset manual order?");
  assert.equal(nodes.get("confirmDialogMessage").textContent, "Return to Letterboxd rating sort?");
  assert.equal(nodes.get("confirmDialogAction").textContent, "Reset order");
  dialog.close("cancel");
  assert.equal(await reset, false);

  const discard = vm.runInContext(
    'confirmAction("Discard tournament?", "Discard unfinished progress?", "Discard tournament")',
    context
  );
  assert.equal(nodes.get("confirmDialogAction").textContent, "Discard tournament");
  dialog.close("confirm");
  assert.equal(await discard, true);

  const dismissed = vm.runInContext(
    'confirmAction("Reset manual order?", "Return to Letterboxd rating sort?", "Reset order")',
    context
  );
  dialog.close();
  assert.equal(await dismissed, false);
});

test("profile setup offers re-sync and an explicit per-session bypass", async () => {
  const nodes = new Map();
  const getNode = (id) => {
    if (!nodes.has(id)) {
      const classes = new Set(["hidden"]);
      nodes.set(id, {
        classList: {
          add(name) { classes.add(name); },
          remove(name) { classes.delete(name); },
          toggle(name, force) { if (force) classes.add(name); else classes.delete(name); },
          contains(name) { return classes.has(name); },
        },
        textContent: "",
        innerHTML: "",
        dataset: {},
        focus() { this.focused = true; },
      });

    }
    return nodes.get(id);
  };
  const context = vm.createContext({
    document: { addEventListener() {}, getElementById: getNode },
    window: {},
  });

  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    state.session = {
      username: "someone",
      normal_curve: {
        parameters: { mean: 2.75, bias: 0, std_dev: 1 },
        buckets: STAR_BUCKETS.map((rating) => ({
          rating, label: formatStars(rating), original_count: 1,
          normal_count: 1, probability_pct: 10,
        })),
      },
    };
    state.session.normal_curve.films = [
      { original_rating: 5, normal_rating: 0.5 },
      { original_rating: 0.5, normal_rating: 5 },
    ];
  `, context);
  assert.equal(vm.runInContext("hasMatchingDistribution()", context), true);
  vm.runInContext("renderAddMovieMode()", context);
  assert.equal(getNode("profileSetupPage").classList.contains("hidden"), true);
  assert.equal(getNode("addMovieEntryCard").classList.contains("hidden"), false);

  vm.runInContext(`
    state.session.normal_curve.buckets[0].original_count = 0;
    state.session.normal_curve.buckets[1].original_count = 2;
    renderAddMovieMode();
  `, context);
  assert.equal(vm.runInContext("hasMatchingDistribution()", context), false);
  assert.equal(getNode("profileSetupPage").classList.contains("hidden"), false);
  assert.equal(getNode("addMovieEntryCard").classList.contains("hidden"), true);
  assert.equal(getNode("addAppModeBtn").textContent, "Get Started");
  assert.equal(
    getNode("profileSetupSummary").textContent,
    "This app helps you shape your star ratings into a rating curve. Rank the 2 movies you've seen from #1 to #2, and we'll group them into star-rating buckets."
  );
  const html = fs.readFileSync(require.resolve("../static/index.html"), "utf8");
  assert.match(html, /<h2>Your ratings don't match the target&nbsp;curve<\/h2>/);
  const styles = fs.readFileSync(require.resolve("../static/styles.css"), "utf8");
  assert.match(styles, /\.profile-setup h2 \{[^}]*font-size: clamp\(1\.2rem, 2\.8vw, 1\.85rem\);/s);
  assert.match(html, /Sorting here won't change your Letterboxd ratings\. Update your stars there, then re-sync here to see the result\./);
  assert.doesNotMatch(html, /rating levels differ/);
  assert.equal((getNode("profileSetupChart").innerHTML.match(/class="normal-col"/g) || []).length, 10);
  assert.equal(getNode("addMovieBattleCard").classList.contains("hidden"), true);
  assert.equal(getNode("addMovieResultCard").classList.contains("hidden"), true);

  const lookups = [];
  context.lookups = lookups;
  await vm.runInContext(`
    startLookup = async (username, forceRefresh) => {
      lookups.push({ username, forceRefresh });
    };
    resyncProfileSetup();
  `, context);
  assert.deepEqual(JSON.parse(JSON.stringify(lookups)), [{ username: "someone", forceRefresh: true }]);
  assert.equal(getNode("profileSetupResyncBtn").disabled, false);
  assert.equal(getNode("profileSetupPage").classList.contains("hidden"), false);

  vm.runInContext("skipProfileSetupForCurrentSession()", context);
  assert.equal(vm.runInContext("isProfileSetupRequired()", context), false);
  assert.equal(getNode("profileSetupPage").classList.contains("hidden"), true);
  assert.equal(getNode("addMovieEntryCard").classList.contains("hidden"), false);
  assert.equal(getNode("newMovieInput").focused, true);
  assert.equal(getNode("addAppModeBtn").textContent, "+ Add Movie");

  vm.runInContext(`
    state.session.normal_curve.buckets[0].original_count = 1;
    state.session.normal_curve.buckets[1].original_count = 1;
    renderAddMovieMode();
  `, context);
  assert.equal(getNode("profileSetupPage").classList.contains("hidden"), true);
  assert.equal(getNode("addAppModeBtn").textContent, "+ Add Movie");
});

test("re-sync sends the current curve settings before their delayed save", async () => {
  const requests = [];
  const nodes = new Map();
  const getNode = (id) => {
    if (!nodes.has(id)) nodes.set(id, { disabled: false });
    return nodes.get(id);
  };
  const context = vm.createContext({
    document: { addEventListener() {}, getElementById: getNode },
    window: {},
    fetch: async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ status: "completed", session: { username: "viewer" } }) };
    },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    state.session = {
      username: "viewer",
      settings: { mean: 3.1, bias: 2.4, std_dev: 0.85, include_unrated: true },
      normal_curve: { films: [{ slug: "first" }] },
    };
    showError = () => {};
    setProgress = () => {};
    completeLookupSession = (session) => session;
  `, context);
  await vm.runInContext('startLookup("viewer", true)', context);
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0])), {
    username: "viewer", force_refresh: true, max_pages: 139, include_unrated: true,
    ordered_slugs: ["first"], mean: 3.1, bias: 2.4, std_dev: 0.85,
  });
  await vm.runInContext('startLookup("other", true)', context);
  assert.equal(requests[1].bias, undefined);
});
