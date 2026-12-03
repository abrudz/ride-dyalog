// APL input for a text field, as RIDE's session takes it. The prefix key followed by a key types
// the key's glyph, the prefix followed by a space types the prefix, and RIDE's language bar types
// into the field while it has focus. RIDE's preferences give the prefix (D.prf.prefixKey) and the
// glyphs (D.bq: the keyboard layout and the user's prefix maps); both are read at each keystroke,
// so a change to them applies at once.

// The edit an input event asks for: { from, to, text } replaces the prefix and the key typed after
// it, or null. Only a prefix typed immediately before the key combines with it. A prefix composed
// through a dead key counts as typed, as it does in RIDE's editors.
export function prefixInput() {
  // The caret's position after a freshly typed prefix, or -1.
  let armed = -1;
  return ({ inputType, data, value, caret }, { prefix, glyphs }) => {
    const key = inputType === "insertText" && typeof data === "string" && [...data].length === 1;
    const after = armed;
    armed = (key || inputType === "insertCompositionText") && data === prefix ? caret : -1;
    if (!key || after < 0 || caret !== after + data.length || value.slice(after - prefix.length, after) !== prefix) return null;
    const text = data === " " ? prefix : glyphs[data];
    if (!text) return null;
    armed = -1;
    return { from: after - prefix.length, to: caret, text };
  };
}

const rideKeys = () => (globalThis.D?.prf?.prefixKey && D.bq ? { prefix: D.prf.prefixKey(), glyphs: D.bq } : null);

// RIDE builds its language bar from <b> elements, one per glyph (ide.js lbarRecreate), and lets
// them be dragged to reorder the bar once the pointer has moved this far (jQuery UI's distance).
const DRAG_DISTANCE = 8;

// Gives `field` (a textarea or text input) APL input.
export function aplField(field, keys = rideKeys) {
  const combine = prefixInput();
  // The field's own edits raise input events, which are not typing.
  let editing = false;
  // insertText keeps the browser's undo history; setRangeText, where execCommand is not
  // supported, does not.
  const edit = (from, to, text) => {
    editing = true;
    try {
      field.setSelectionRange(from, to);
      if (!document.execCommand("insertText", false, text)) field.setRangeText(text, from, to, "end");
    } finally {
      editing = false;
    }
  };

  field.addEventListener("input", (event) => {
    const current = keys();
    if (editing || !current) return;
    const change = combine({ inputType: event.inputType, data: event.data, value: field.value, caret: field.selectionStart }, current);
    if (change) edit(change.from, change.to, change.text);
  });

  // The language bar's glyph an event is on, while the field has focus.
  const glyph = (event) => {
    const { target } = event;
    const on = document.activeElement === field && target instanceof Element && target.nodeName === "B" && target.closest("#lb");
    return on && /\S/.test(target.textContent) ? target.textContent : "";
  };
  // Where a press on a glyph began; a press that moves far enough to drag is not a click.
  let pressed = null;
  document.addEventListener("mousedown", (event) => {
    pressed = glyph(event) ? { x: event.clientX, y: event.clientY } : null;
    // Keeps the focus in the field.
    if (pressed) event.preventDefault();
  }, true);
  document.addEventListener("mousemove", (event) => {
    if (pressed && Math.max(Math.abs(event.clientX - pressed.x), Math.abs(event.clientY - pressed.y)) >= DRAG_DISTANCE) pressed = null;
  }, true);
  // Captured on the document, before RIDE's handler on the bar would type the glyph in the session.
  document.addEventListener("click", (event) => {
    const text = glyph(event);
    const clicked = pressed;
    pressed = null;
    if (!text || !clicked) return;
    event.stopPropagation();
    event.preventDefault();
    edit(field.selectionStart, field.selectionEnd, text);
  }, true);
}
