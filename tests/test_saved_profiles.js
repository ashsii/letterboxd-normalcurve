const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

test("saved profiles keep only the two most recently loaded users", () => {
  const storage = new Map();
  storage.set("ltrbx_local_saved_profiles_v1", JSON.stringify(
    ["first", "second", "third"].map((username) => ({ username, total_films: 1 }))
  ));
  const context = vm.createContext({
    document: { addEventListener() {} },
    window: {
      localStorage: {
        getItem(key) { return storage.get(key) || null; },
        setItem(key, value) { storage.set(key, value); },
      },
    },
  });

  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext("loadSavedSessionsList = () => {};", context);
  assert.deepEqual(Array.from(vm.runInContext("getLocalSavedProfiles().map((s) => s.username)", context)), [
    "first", "second",
  ]);
  vm.runInContext("recordLocalSavedProfile({ username: 'fourth', total_films: 25 });", context);
  assert.deepEqual(
    JSON.parse(storage.get("ltrbx_local_saved_profiles_v1")).map((profile) => profile.username),
    ["fourth", "first"]
  );
});

test("saved profile chips omit film counts and retain full usernames", () => {
  const storage = new Map([["ltrbx_local_saved_profiles_v1", JSON.stringify([
    { username: "long-username-one", total_films: 296 },
    { username: "long-username-two", total_films: 111 },
  ])]]);
  const bar = { classList: { add() {}, remove() {} } };
  const list = { innerHTML: "", querySelectorAll() { return []; } };
  const context = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) { return id === "savedSessionsBar" ? bar : id === "savedSessionsList" ? list : null; },
    },
    window: { localStorage: { getItem(key) { return storage.get(key); } } },
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext("loadSavedSessionsList()", context);
  assert.match(list.innerHTML, /@long-username-one/);
  assert.match(list.innerHTML, /@long-username-two/);
  assert.doesNotMatch(list.innerHTML, /\(296\)|\(111\)/);
});

test("loading a profile collapses mobile controls while retaining save feedback", () => {
  const nodes = new Map();
  let blurred = 0;
  const createNode = () => {
    const classes = new Set(["hidden"]);
    return {
      classList: {
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        toggle(name) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name);
          return true;
        },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { this[name] = value; },
      blur() { blurred += 1; },
      textContent: "",
    };
  };
  const document = {
    addEventListener() {},
    body: createNode(),
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, createNode());
      return nodes.get(id);
    },
  };
  const context = vm.createContext({ document, window: {} });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext(`
    renderAll = () => {};
    populateBinaryTargetSelect = () => {};
    recordLocalSavedProfile = () => {};
    updateLookupButtonState = () => {};
    state.addMovie.skipProfileSetup = true;
    applySession({
      username: "ashsii",
      total_films: 296,
      normal_curve: { films: [], buckets: [] },
      settings: { mean: 2.75, bias: 0, std_dev: 1 },
    });

  `, context);
  assert.equal(vm.runInContext("state.addMovie.skipProfileSetup", context), false);
  assert.equal(vm.runInContext("isProfileSetupRequired()", context), true);
  assert.equal(document.body.classList.contains("has-profile"), true);
  assert.equal(nodes.get("mobileProfileBtn").classList.contains("hidden"), false);
  assert.equal(nodes.get("mobileProfileBtn")["aria-expanded"], "false");
  assert.equal(nodes.get("mobileProfileName").textContent, "@ashsii");
  assert.equal(nodes.get("saveStatusIndicator").textContent, "Saved Ordered List on Server");
  assert.equal(nodes.get("mobileSaveStatus").textContent, "");
  assert.equal(nodes.get("mobileSaveStatus")["aria-label"], "Saved Ordered List on Server");
  vm.runInContext('setSaveStatus("Save Error")', context);
  assert.equal(nodes.get("mobileSaveStatus").textContent, "Save Error");
  vm.runInContext("toggleMobileProfile()", context);
  assert.equal(document.body.classList.contains("mobile-profile-open"), true);
  assert.equal(nodes.get("mobileProfileBtn")["aria-expanded"], "true");
  assert.equal(blurred, 0);
  vm.runInContext("toggleMobileProfile()", context);
  assert.equal(document.body.classList.contains("mobile-profile-open"), false);
  assert.equal(nodes.get("mobileProfileBtn")["aria-expanded"], "false");
  assert.equal(blurred, 1);
});

test("mobile lookup label changes from Load to Resync for the active username", () => {
  const input = { value: "different" };
  const button = { dataset: {}, textContent: "", innerHTML: "", title: "" };
  const context = vm.createContext({
    document: {
      addEventListener() {},
      getElementById(id) { return id === "lookupBtn" ? button : id === "usernameInput" ? input : null; },
    },
    window: {},
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  vm.runInContext('state.session = {username: "ashsii"}; updateLookupButtonState()', context);
  assert.equal(button.dataset.mobileLabel, "Load");
  assert.match(button.innerHTML, /lookup-desktop-label">Load Profile/);
  input.value = "ashsii";
  vm.runInContext("updateLookupButtonState()", context);
  assert.equal(button.dataset.mobileLabel, "Resync");
  assert.match(button.innerHTML, /Keeps Order/);
});
