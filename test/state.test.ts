import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, it } from "node:test";
import { bindingPromptFileName, StateStore } from "../src/state.ts";
import { quietLog, tempDir } from "./helpers.ts";

describe("bindingPromptFileName", () => {
  it("maps binding keys to flat, safe file names", () => {
    assert.equal(bindingPromptFileName("ch:C123ABC"), "ch_C123ABC.md");
    assert.equal(bindingPromptFileName("dm:U111"), "dm_U111.md");
  });

  it("cannot escape the prompts directory", () => {
    for (const key of ["../../etc/passwd", "ch:../x", "a/b\\c", "..", "ch:C1\0x"]) {
      const name = bindingPromptFileName(key);
      assert.ok(!name.includes("/") && !name.includes("\\") && !name.includes(".."), name);
      assert.equal(basename(name), name);
      assert.match(name, /^[A-Za-z0-9_-]+\.md$/);
    }
  });
});

describe("StateStore binding prompts", () => {
  it("writes the text to <stateDir>/prompts/<key>.md with mode 0600 and records it in state.json", () => {
    const dir = tempDir();
    const state = new StateStore(dir, quietLog);
    const file = state.setBindingPrompt("ch:C1", "be terse", "U111");
    assert.equal(file, join(dir, "prompts", "ch_C1.md"));
    assert.equal(readFileSync(file, "utf8"), "be terse");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dirname(file)).mode & 0o077, 0, "prompts dir is private");
    const saved = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as { bindingPrompts: Record<string, { setBy: string }> };
    assert.equal(saved.bindingPrompts["ch:C1"]?.setBy, "U111");
    assert.ok(!readFileSync(join(dir, "state.json"), "utf8").includes("be terse"), "text is not in state.json");
  });

  it("survives a reload (gateway restart)", () => {
    const dir = tempDir();
    new StateStore(dir, quietLog).setBindingPrompt("dm:U111", "first\nsecond", "U111");
    const reloaded = new StateStore(dir, quietLog);
    assert.equal(reloaded.bindingPromptText("dm:U111"), "first\nsecond");
    assert.equal(reloaded.bindingPromptFile("dm:U111"), join(dir, "prompts", "dm_U111.md"));
  });

  it("keeps bindings independent", () => {
    const state = new StateStore(tempDir(), quietLog);
    state.setBindingPrompt("ch:CA", "only A", "U111");
    assert.equal(state.bindingPromptText("ch:CA"), "only A");
    assert.equal(state.bindingPromptFile("ch:CB"), undefined);
    state.setBindingPrompt("ch:CB", "only B", "U111");
    state.setBindingPrompt("ch:CA", "A replaced", "U111");
    assert.equal(state.bindingPromptText("ch:CA"), "A replaced");
    assert.equal(state.bindingPromptText("ch:CB"), "only B");
    assert.notEqual(state.bindingPromptFile("ch:CA"), state.bindingPromptFile("ch:CB"));
  });

  it("clears one binding's prompt and its file, persistently", () => {
    const dir = tempDir();
    const state = new StateStore(dir, quietLog);
    const fileA = state.setBindingPrompt("ch:CA", "A", "U111");
    state.setBindingPrompt("ch:CB", "B", "U111");
    assert.equal(state.clearBindingPrompt("ch:CA"), true);
    assert.equal(state.clearBindingPrompt("ch:CA"), false);
    assert.throws(() => statSync(fileA), { code: "ENOENT" });
    const reloaded = new StateStore(dir, quietLog);
    assert.equal(reloaded.bindingPromptFile("ch:CA"), undefined);
    assert.equal(reloaded.bindingPromptText("ch:CB"), "B");
    assert.deepEqual(Object.keys(reloaded.bindingPrompts), ["ch:CB"]);
  });

  it("loads a state.json written before binding prompts existed", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, channels: { C1: { cwd: dir, boundBy: "U111", boundAt: "x" } }, sessions: {} }));
    const legacy = new StateStore(dir, quietLog);
    assert.equal(legacy.channels.C1?.cwd, dir);
    assert.deepEqual(legacy.bindingPrompts, {});
    assert.equal(legacy.bindingPromptFile("ch:C1"), undefined);
  });
});
