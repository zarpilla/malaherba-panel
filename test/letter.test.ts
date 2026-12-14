import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { gameById } from "../src/games.ts";
import { htmlOf, textOf } from "../src/letter.ts";

test("an email: the game's name and colour, the code on its own, and what a player wrote as it is", () => {
  const game = gameById("vesper")!;
  const body = "Hola <b>& «tu»\nsegona línia\n\n012345\n\nFins aviat";
  const html = htmlOf(game, "Codi <1>", body, "ca");
  assert.ok(html.includes(game.name) && html.includes(game.color));
  assert.match(html, /monospace[^>]*>012345<\/p>/);
  assert.ok(html.includes("&#60;b&#62;&#38; «tu»<br>segona línia"));
  assert.ok(!html.includes("<b>") && !/<img|url\(/.test(html));
  assert.ok(textOf(body).startsWith(body));
});
