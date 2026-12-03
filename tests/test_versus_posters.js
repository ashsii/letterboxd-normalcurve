const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

function loadApp() {
  const window = {};
  const context = vm.createContext({
    document: { addEventListener() {} },
    window,
    URLSearchParams,
  });
  vm.runInContext(fs.readFileSync(require.resolve("../static/app.js"), "utf8"), context);
  return { context, window };
}

test("versus posters request a larger CDN image without changing ordinary thumbnails", () => {
  const { context } = loadApp();
  context.film = {
    id: "426406",
    slug: "parasite-2019",
    title: "Parasite",
    year: 2019,
    poster_url: "https://a.ltrbxd.com/resized/film-poster/4/2/6/4/0/6/426406-parasite-2019-0-150-0-225-crop.jpg?v=abc12345",
  };
  const original = vm.runInContext("renderPosterThumb(film)", context);
  const versus = vm.runInContext("renderPosterThumb(film, true)", context);
  assert.match(original, /src="[^"]+-0-150-0-225-crop\.jpg\?v=abc12345"/);
  assert.doesNotMatch(original, /data-original-url/);
  assert.match(versus, /src="[^"]+-0-500-0-750-crop\.jpg\?v=abc12345"/);
  assert.match(versus, /data-original-url="[^"]+-0-150-0-225-crop\.jpg\?v=abc12345"/);
  assert.match(versus, /data-fallback-url="\/api\/poster\/parasite-2019\?/);

  context.film.poster_url = "https://example.com/other-poster.jpg";
  assert.match(vm.runInContext("renderPosterThumb(film, true)", context), /src="https:\/\/example\.com\/other-poster\.jpg"/);
  context.film.poster_url = null;
  assert.match(vm.runInContext("renderPosterThumb(film, true)", context), /src="\/api\/poster\/parasite-2019\?/);
});

test("failed larger poster falls back to original, then existing poster endpoint", () => {
  const { window } = loadApp();
  const attributes = new Map([
    ["data-original-url", "https://a.ltrbxd.com/original.jpg"],
    ["data-fallback-url", "/api/poster/parasite-2019"],
    ["data-tried-fallback", "0"],
  ]);
  const img = {
    src: "",
    getAttribute(name) { return attributes.get(name) ?? null; },
    setAttribute(name, value) { attributes.set(name, value); },
    removeAttribute(name) { attributes.delete(name); },
  };
  window.handlePosterError(img);
  assert.equal(img.src, "https://a.ltrbxd.com/original.jpg");
  window.handlePosterError(img);
  assert.equal(img.src, "/api/poster/parasite-2019");
  assert.equal(attributes.get("data-tried-fallback"), "1");
});
