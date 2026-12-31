export const BUTTONS = Object.freeze({
  A: 1 << 0,
  B: 1 << 1,
  X: 1 << 2,
  Y: 1 << 3,
  START: 1 << 4,
  L: 1 << 5,
  R: 1 << 6,
  Z: 1 << 7,
  D_UP: 1 << 8,
  D_DOWN: 1 << 9,
  D_LEFT: 1 << 10,
  D_RIGHT: 1 << 11,
  STICK_UP: 1 << 12,
  STICK_DOWN: 1 << 13,
  STICK_LEFT: 1 << 14,
  STICK_RIGHT: 1 << 15,
  C_STICK_UP: 1 << 16,
  C_STICK_DOWN: 1 << 17,
  C_STICK_LEFT: 1 << 18,
  C_STICK_RIGHT: 1 << 19
});

export const CONTROL_LABELS = Object.freeze([
  "A",
  "B",
  "X",
  "Y",
  "START",
  "L",
  "R",
  "Z",
  "D_UP",
  "D_DOWN",
  "D_LEFT",
  "D_RIGHT",
  "STICK_UP",
  "STICK_DOWN",
  "STICK_LEFT",
  "STICK_RIGHT",
  "C_STICK_UP",
  "C_STICK_DOWN",
  "C_STICK_LEFT",
  "C_STICK_RIGHT"
]);

export const DEFAULT_KEY_BINDINGS = Object.freeze({
  KeyX: "A",
  KeyZ: "B",
  KeyV: "X",
  KeyB: "Y",
  Enter: "START",
  KeyQ: "L",
  KeyE: "R",
  KeyC: "Z",
  ArrowUp: "D_UP",
  ArrowDown: "D_DOWN",
  ArrowLeft: "D_LEFT",
  ArrowRight: "D_RIGHT",
  KeyW: "STICK_UP",
  KeyS: "STICK_DOWN",
  KeyA: "STICK_LEFT",
  KeyD: "STICK_RIGHT",
  KeyI: "C_STICK_UP",
  KeyK: "C_STICK_DOWN",
  KeyJ: "C_STICK_LEFT",
  KeyL: "C_STICK_RIGHT"
});

// Indexed by the W3C standard-mapping button number.
const STANDARD_GAMEPAD_BUTTONS = Object.freeze([
  "A",
  "B",
  "X",
  "Y",
  "L",
  "R",
  null,
  null,
  "Z",
  "START",
  null,
  null,
  "D_UP",
  "D_DOWN",
  "D_LEFT",
  "D_RIGHT"
]);

export const DEFAULT_PAD_STATE = Object.freeze({
  mask: 0,
  stickX: 0x80,
  stickY: 0x80,
  cStickX: 0x80,
  cStickY: 0x80,
  triggerLeft: 0,
  triggerRight: 0,
  analogA: 0,
  analogB: 0
});

const GAMEPAD_STATE_FIELDS = Object.freeze([
  "mask",
  "stickX",
  "stickY",
  "cStickX",
  "cStickY",
  "triggerLeft",
  "triggerRight",
  "analogA",
  "analogB"
]);

export function resolveKeyboardButton(code, bindings = DEFAULT_KEY_BINDINGS) {
  return bindings[code] ?? null;
}

const ENTER_INPUT_TYPES = new Set(["button", "checkbox", "file", "radio", "reset", "submit"]);

// Whether a key press belongs to the page rather than to the game: a browser
// shortcut, or a key that operates the control the user moved to with Tab. A
// control left focused by a mouse click does not take keys away from the game.
// :focus-visible cannot tell the two apart: it turns true on the first key
// press after a click.
export function isPageKey(event, tabNavigation) {
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return true;
  }
  if (!tabNavigation) {
    return false;
  }
  const { target } = event;
  switch (target.tagName) {
    case "SELECT":
    case "TEXTAREA":
      return true;
    case "BUTTON":
    case "A":
    case "SUMMARY":
      return event.code === "Enter";
    case "INPUT":
      if (target.type === "range") return event.code.startsWith("Arrow");
      return ENTER_INPUT_TYPES.has(target.type) ? event.code === "Enter" : true;
    default:
      return false;
  }
}

export function updatePressedSet(pressed, button, isPressed) {
  const next = new Set(pressed);

  if (!button) {
    return next;
  }

  if (isPressed) {
    next.add(button);
  } else {
    next.delete(button);
  }

  return next;
}

export function buttonMaskFromPressed(pressed) {
  let mask = 0;

  for (const button of pressed) {
    mask |= BUTTONS[button] ?? 0;
  }

  return mask >>> 0;
}

// §28ci gamepad deadzones, split into two scales:
//   ANALOG: small, so real-use axis motion reads smoothly through to the
//     emulated stick byte. Too-large here and slow stick movements feel
//     "snapped" / digital.
//   DIGITAL: large, so drift on worn Xbox sticks (commonly idles at
//     0.3-0.45 magnitude) doesn't fire phantom STICK_UP / C_STICK_*
//     pressed events. Those are the events that drive menu navigation
//     and the C-stick camera, so they must be drift-tolerant.
// User-reported symptoms in Chrome (2026-05-25): c-stick moving the
// screen and up-button stuck pressed at rest — both fixed by raising the
// digital threshold past typical Xbox drift.
const DEFAULT_GAMEPAD_ANALOG_DEADZONE = 0.18;
const DEFAULT_GAMEPAD_DIGITAL_DEADZONE = 0.55;

export function selectPreferredGamepad(gamepads) {
  let fallback = null;
  let preferred = null;
  let preferredButtonCount = -1;
  const length = Number(gamepads?.length) || 0;

  for (let index = 0; index < length; index += 1) {
    const gamepad = gamepads[index];
    if (!gamepad) {
      continue;
    }
    // Pedals and shifters have axes that rest at an extreme, which would hold
    // a stick over. Without a single button a device is no game controller.
    if (gamepad.buttons?.length > 0) fallback ??= gamepad;
    if (gamepad.mapping !== "standard") {
      continue;
    }

    const buttonCount = Number(gamepad.buttons?.length) || 0;
    if (!preferred || buttonCount > preferredButtonCount) {
      preferred = gamepad;
      preferredButtonCount = buttonCount;
    }
  }

  return preferred || fallback;
}

export function gamepadInputsEqual(left, right) {
  if (left === right) {
    return true;
  }
  if (!left || !right || left.pressed?.size !== right.pressed?.size) {
    return false;
  }

  // Index loop and size check: this runs at 500 Hz and iterators allocate.
  if (left.pressed.size > 0) {
    for (const button of left.pressed) {
      if (!right.pressed.has(button)) {
        return false;
      }
    }
  }
  for (let index = 0; index < GAMEPAD_STATE_FIELDS.length; index += 1) {
    const field = GAMEPAD_STATE_FIELDS[index];
    if (left.state?.[field] !== right.state?.[field]) {
      return false;
    }
  }
  return true;
}

export function pressedFromGamepad(
  gamepad,
  digitalThreshold = DEFAULT_GAMEPAD_DIGITAL_DEADZONE
) {
  return readGamepadInput(gamepad, createGamepadInput(), digitalThreshold).pressed;
}

export function createGamepadInput() {
  return { pressed: new Set(), state: { ...DEFAULT_PAD_STATE } };
}

// Overwrites and returns `target`. The 500 Hz poll passes the same scratch
// object until something changes, so an idle pad allocates next to nothing.
// clear() replaces the Set's backing store even when the Set is empty.
export function readGamepadInput(
  gamepad,
  target = createGamepadInput(),
  digitalThreshold = DEFAULT_GAMEPAD_DIGITAL_DEADZONE,
  analogDeadzone = DEFAULT_GAMEPAD_ANALOG_DEADZONE
) {
  const { pressed, state } = target;
  if (pressed.size > 0) pressed.clear();
  Object.assign(state, DEFAULT_PAD_STATE);

  if (!gamepad) {
    return target;
  }

  const { buttons, axes } = gamepad;
  for (let index = 0; index < STANDARD_GAMEPAD_BUTTONS.length; index += 1) {
    const button = STANDARD_GAMEPAD_BUTTONS[index];
    if (button && buttons[index]?.pressed) {
      pressed.add(button);
      state.mask |= BUTTONS[button];
    }
  }

  // A shoulder button is a full trigger pull. Standard pads always report the
  // analog trigger too, so its value (0 at rest) must not hide the button.
  state.triggerLeft = buttons[4]?.pressed ? 0xff : unitToByte(buttons[6]?.value);
  state.triggerRight = buttons[5]?.pressed ? 0xff : unitToByte(buttons[7]?.value);
  if (state.triggerLeft >= 0x80) {
    pressed.add("L");
    state.mask |= BUTTONS.L;
  }
  if (state.triggerRight >= 0x80) {
    pressed.add("R");
    state.mask |= BUTTONS.R;
  }

  if (buttons[0]?.pressed) state.analogA = 0xff;
  if (buttons[1]?.pressed) state.analogB = 0xff;

  const leftX = axes[0] ?? 0;
  const leftY = axes[1] ?? 0;
  const rightX = axes[2] ?? 0;
  const rightY = axes[3] ?? 0;
  state.stickX = axisToPadByte(leftX, false, analogDeadzone);
  state.stickY = axisToPadByte(leftY, true, analogDeadzone);
  state.cStickX = axisToPadByte(rightX, false, analogDeadzone);
  state.cStickY = axisToPadByte(rightY, true, analogDeadzone);

  if (leftX <= -digitalThreshold) pressed.add("STICK_LEFT");
  if (leftX >= digitalThreshold) pressed.add("STICK_RIGHT");
  if (leftY <= -digitalThreshold) pressed.add("STICK_UP");
  if (leftY >= digitalThreshold) pressed.add("STICK_DOWN");
  if (rightX <= -digitalThreshold) pressed.add("C_STICK_LEFT");
  if (rightX >= digitalThreshold) pressed.add("C_STICK_RIGHT");
  if (rightY <= -digitalThreshold) pressed.add("C_STICK_UP");
  if (rightY >= digitalThreshold) pressed.add("C_STICK_DOWN");

  return target;
}

// Combines every input source into the names shown in the UI and the pad state
// sent to the core. The gamepad's STICK_* names are for display only: as
// digital presses they would replace the analog position with a fixed one, both
// here and in the core, which also acts on the STICK_* mask bits.
export function combineInputs(keyboardPressed, touchPressed, gamepadInput = null) {
  const digital = mergePressedSets(keyboardPressed, touchPressed);
  return {
    pressed: gamepadInput ? mergePressedSets(digital, gamepadInput.pressed) : digital,
    state: inputStateFromPressed(digital, gamepadInput?.state)
  };
}

export function mergePressedSets(...sets) {
  const merged = new Set();

  for (const set of sets) {
    for (const button of set) {
      merged.add(button);
    }
  }

  return merged;
}

export function formatControlLabel(label) {
  return label.replaceAll("_", " ");
}

export function inputStateFromPressed(pressed, analogState = null) {
  const state = analogState ? { ...DEFAULT_PAD_STATE, ...analogState } : { ...DEFAULT_PAD_STATE };
  state.mask = buttonMaskFromPressed(pressed) | (state.mask >>> 0);

  applyDigitalAxis(state, pressed, "STICK_LEFT", "STICK_RIGHT", "stickX");
  applyDigitalAxis(state, pressed, "STICK_DOWN", "STICK_UP", "stickY");
  applyDigitalAxis(state, pressed, "C_STICK_LEFT", "C_STICK_RIGHT", "cStickX");
  applyDigitalAxis(state, pressed, "C_STICK_DOWN", "C_STICK_UP", "cStickY");

  if (pressed.has("L")) state.triggerLeft = 0xff;
  if (pressed.has("R")) state.triggerRight = 0xff;
  if (pressed.has("A")) state.analogA = 0xff;
  if (pressed.has("B")) state.analogB = 0xff;

  return state;
}

function applyDigitalAxis(state, pressed, negativeButton, positiveButton, field) {
  const negative = pressed.has(negativeButton);
  const positive = pressed.has(positiveButton);
  if (negative === positive) {
    return;
  }

  state[field] = positive ? 0xe0 : 0x20;
}

function axisToPadByte(axis, invert, deadzone) {
  // §28ci post-deadzone scaling. Without it, axis values just past the
  // deadzone jump to ~deadzone%-of-full immediately, so stick-drift at
  // 0.3-0.4 magnitude that barely clears a 0.2 deadzone still produces
  // a 20%-off-center byte → visible camera drift. Subtract the deadzone
  // and re-scale the surviving 0..1-deadzone range to 0..1 so the byte
  // starts at center and only moves smoothly with real input.
  if (!Number.isFinite(axis)) return clampByte(0x80);
  const mag = Math.abs(axis);
  if (mag < deadzone) return clampByte(0x80);
  const scaled = ((mag - deadzone) / (1 - deadzone)) * Math.sign(axis);
  const oriented = invert ? -scaled : scaled;
  return clampByte(Math.round(0x80 + oriented * 0x60));
}

function unitToByte(value) {
  return clampByte(Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 0xff));
}

function clampByte(value) {
  return Math.max(0, Math.min(0xff, value | 0));
}
