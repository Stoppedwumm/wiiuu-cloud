import { test } from "node:test";
import assert from "node:assert/strict";
import { userSettings, game, profile, input, id } from "../server/schema.js";
test("user cannot submit execution settings, arbitrary arguments, or admin fields", () => {
  for (const field of ["resolutionScale", "cpu", "admin", "args"])
    assert.throws(() => userSettings.parse({ [field]: 1 }));
  assert.throws(() => userSettings.parse({ timezone: "not-a-timezone" }));
});
test("ROM paths and IDs cannot escape approved roots", () => {
  for (const rom of [
    "../secret.nsp",
    "/etc/passwd",
    "sub/game.nsp",
    "game.nsp;touch x",
    "game.nsp\n",
    "sub\\game.nsp",
    "..\\game.nsp",
    "game\0.nsp",
    "game\r.nsp",
    "game\t.nsp",
    ".hidden.nsp",
    "game.nsz",
    "game.nsp\u2028",
  ])
    assert.throws(() => game.parse({ title: "x", rom }));
  for (const key of ["../users", "a/b", "a.b", ""])
    assert.throws(() => id.parse(key));
  assert.equal(
    game.parse({ title: "Example", rom: "Example Game.nsp" }).rom,
    "Example Game.nsp",
  );
});
test("performance overrides are bounded and controllers cannot carry raw keys", () => {
  assert.throws(() => profile.parse({ cpu: 0 }));
  assert.throws(() => profile.parse({ graphicsBackend: ";rm -rf /" }));
  assert.throws(() =>
    input.parse({ buttons: Array(16).fill(false), axes: [0, 0, 0, Infinity] }),
  );
  assert.throws(() =>
    input.parse({
      buttons: Array(16).fill(false),
      axes: [0, 0, 0, 0],
      key: "Escape",
    }),
  );
});

test("default profiles remain valid when stored and parsed again", () =>
  assert.deepEqual(profile.parse(profile.parse({})), profile.parse({})));

test("catalog accepts common title filenames and preserves them exactly", () => {
  for (const rom of [
    "Mario Kart 8 Deluxe [0100152000022000][v0].nsp",
    "[EU] Game (Update v1.2).NSP",
    "Pokémon™ - Let's Go, Pikachu! [v0].xci",
    "Homebrew & Tools (v2).nro",
  ]) {
    assert.equal(game.parse({ title: "Example", rom }).rom, rom);
  }
  assert.throws(() =>
    game.parse({ title: "Example", rom: "a".repeat(252) + ".nsp" }),
  );
});
