import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  BUTTONS,
  DEFAULT_PAD_STATE,
  buttonMaskFromPressed,
  combineInputs,
  createGamepadInput,
  formatControlLabel,
  inputStateFromPressed,
  isPageKey,
  mergePressedSets,
  pressedFromGamepad,
  readGamepadInput,
  resolveKeyboardButton,
  gamepadInputsEqual,
  selectPreferredGamepad,
  updatePressedSet
} from "../src/input.js";

test("keyboard bindings resolve GameCube-style controls", () => {
  assert.equal(resolveKeyboardButton("KeyX"), "A");
  assert.equal(resolveKeyboardButton("KeyZ"), "B");
  assert.equal(resolveKeyboardButton("KeyW"), "STICK_UP");
  assert.equal(resolveKeyboardButton("KeyA"), "STICK_LEFT");
  assert.equal(resolveKeyboardButton("KeyS"), "STICK_DOWN");
  assert.equal(resolveKeyboardButton("KeyD"), "STICK_RIGHT");
  assert.equal(resolveKeyboardButton("Enter"), "START");
  assert.equal(resolveKeyboardButton("Escape"), null);
});

test("pressed sets convert to a stable bit mask", () => {
  const pressed = new Set(["A", "B", "D_UP"]);
  assert.equal(buttonMaskFromPressed(pressed), BUTTONS.A | BUTTONS.B | BUTTONS.D_UP);
});

test("pressed set updates are immutable", () => {
  const original = new Set(["A"]);
  const next = updatePressedSet(original, "B", true);
  const released = updatePressedSet(next, "A", false);

  assert.deepEqual([...original], ["A"]);
  assert.equal(next.has("B"), true);
  assert.equal(released.has("A"), false);
});

test("gamepad buttons and axes map into pressed controls", () => {
  const gamepad = {
    axes: [0.75, -0.75, -0.75, 0.75],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false }))
  };
  gamepad.buttons[0].pressed = true;
  gamepad.buttons[9].pressed = true;
  gamepad.buttons[6].value = 0.6;

  const pressed = pressedFromGamepad(gamepad);

  assert.equal(pressed.has("A"), true);
  assert.equal(pressed.has("START"), true);
  assert.equal(pressed.has("L"), true);
  assert.equal(pressed.has("STICK_RIGHT"), true);
  assert.equal(pressed.has("STICK_UP"), true);
  assert.equal(pressed.has("C_STICK_LEFT"), true);
  assert.equal(pressed.has("C_STICK_DOWN"), true);
});

test("gamepad input exposes analog GameCube pad state", () => {
  const gamepad = {
    axes: [1, -1, -0.5, 0.5],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }))
  };
  gamepad.buttons[0].pressed = true;
  gamepad.buttons[7].value = 0.75;

  const { pressed, state } = readGamepadInput(gamepad);

  assert.equal(pressed.has("A"), true);
  assert.equal(pressed.has("R"), true);
  assert.equal(state.mask & BUTTONS.A, BUTTONS.A);
  assert.equal(state.analogA, 0xff);
  assert.equal(state.triggerRight, 0xbf);
  assert.equal(state.stickX, 0xe0);
  assert.equal(state.stickY, 0xe0);
  assert.equal(state.cStickX, 0x5b);
  assert.equal(state.cStickY, 0x5b);
});

test("analog movement below the digital deadzone stays analog-only", () => {
  const gamepad = {
    axes: [0.5, -0.5, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }))
  };

  const { pressed, state } = readGamepadInput(gamepad);

  assert.equal(pressed.has("STICK_RIGHT"), false);
  assert.equal(pressed.has("STICK_UP"), false);
  assert.ok(state.stickX > DEFAULT_PAD_STATE.stickX);
  assert.ok(state.stickY > DEFAULT_PAD_STATE.stickY);
});

test("preferred gamepad selection avoids phantom non-standard devices", () => {
  const phantom = { mapping: "", buttons: Array(32) };
  const firstStandard = { mapping: "standard", buttons: Array(12) };
  const fullStandard = { mapping: "standard", buttons: Array(17) };

  assert.equal(selectPreferredGamepad([phantom, firstStandard, fullStandard]), fullStandard);
  assert.equal(selectPreferredGamepad([phantom, null]), phantom);
  assert.equal(selectPreferredGamepad([null]), null);

  const pedals = { mapping: "", buttons: [], axes: [0, 0, 0, -1, -1, -1] };
  assert.equal(selectPreferredGamepad([pedals]), null);
  assert.equal(selectPreferredGamepad([pedals, phantom]), phantom);
});

test("gamepad equality follows the quantized state sent to Dolphin", () => {
  const neutralPad = {
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }))
  };
  const same = readGamepadInput(neutralPad);
  const equivalent = readGamepadInput(neutralPad);
  const moved = readGamepadInput({ ...neutralPad, axes: [0.75, 0, 0, 0] });

  assert.equal(gamepadInputsEqual(same, equivalent), true);
  assert.equal(gamepadInputsEqual(same, moved), false);
  assert.equal(gamepadInputsEqual(null, null), true);
  assert.equal(gamepadInputsEqual(null, same), false);
});

test("gamepad polling suppresses unchanged sync work with a legacy control", async () => {
  const source = await readFile(new URL("../src/app.js", import.meta.url), "utf8");

  assert.match(source, /legacygamepadpoll/);
  assert.match(source, /selectPreferredGamepad\(pads\)/);
  assert.match(source, /gamepadInputsEqual\(lastGamepadInput, nextGamepadInput\)/);
});

test("digital input produces neutral analog defaults with pressed extremes", () => {
  const state = inputStateFromPressed(new Set(["STICK_LEFT", "C_STICK_UP", "B"]));

  assert.equal(state.mask, BUTTONS.STICK_LEFT | BUTTONS.C_STICK_UP | BUTTONS.B);
  assert.equal(state.stickX, 0x20);
  assert.equal(state.stickY, DEFAULT_PAD_STATE.stickY);
  assert.equal(state.cStickX, DEFAULT_PAD_STATE.cStickX);
  assert.equal(state.cStickY, 0xe0);
  assert.equal(state.analogB, 0xff);
});

test("pressed sets merge without duplicates", () => {
  const merged = mergePressedSets(new Set(["A"]), new Set(["A", "B"]));
  assert.deepEqual([...merged], ["A", "B"]);
});

test("control labels are display-friendly", () => {
  assert.equal(formatControlLabel("D_UP"), "D UP");
});

test("a gamepad stick moves the core in proportion, while the UI shows its direction", () => {
  const gamepad = {
    axes: [0.7, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }))
  };
  const input = readGamepadInput(gamepad);
  const { pressed, state } = combineInputs(new Set(["A"]), new Set(), input);

  assert.equal(pressed.has("STICK_RIGHT"), true);
  assert.equal(state.mask, BUTTONS.A);
  assert.equal(state.stickX, input.state.stickX);
  assert.ok(state.stickX < 0xe0);

  const keyboard = combineInputs(new Set(["STICK_LEFT"]), new Set(), input);
  assert.equal(keyboard.state.stickX, 0x20, "a held key still overrides the pad");
});

test("shoulder buttons pull the trigger fully", () => {
  const gamepad = {
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }))
  };
  gamepad.buttons[4] = { pressed: true, value: 1 };
  const { pressed, state } = readGamepadInput(gamepad);
  assert.equal(pressed.has("L"), true);
  assert.equal(state.triggerLeft, 0xff);
  assert.equal(state.triggerRight, 0);
});

test("a reused gamepad buffer keeps nothing from the previous read", () => {
  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  const busy = { axes: [1, 1, 1, 1], buttons: buttons.map(() => ({ pressed: true, value: 1 })) };
  const buffer = createGamepadInput();
  readGamepadInput(busy, buffer);
  readGamepadInput({ axes: [0, 0, 0, 0], buttons }, buffer);
  assert.equal(gamepadInputsEqual(buffer, createGamepadInput()), true);
});

test("page keys stay with the page and game keys with the game", () => {
  const target = (tagName, type) => ({ tagName, type });
  const tabbedTo = (element, code) => isPageKey({ code, target: element }, true);
  const clicked = (element, code) => isPageKey({ code, target: element }, false);

  assert.equal(isPageKey({ code: "KeyC", target: target("BODY"), ctrlKey: true }, false), true);
  assert.equal(tabbedTo(target("BODY"), "KeyC"), false);
  assert.equal(tabbedTo(target("BUTTON"), "Enter"), true);
  assert.equal(tabbedTo(target("BUTTON"), "KeyX"), false);
  assert.equal(clicked(target("BUTTON"), "Enter"), false);
  assert.equal(tabbedTo(target("INPUT", "range"), "ArrowUp"), true);
  assert.equal(clicked(target("INPUT", "range"), "ArrowUp"), false);
  assert.equal(tabbedTo(target("SELECT"), "KeyA"), true);
});
