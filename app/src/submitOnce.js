// @ts-check
// A form is sent once at a time: its buttons are off until the answer is back, so a double press asks for one thing.

/** Forms being sent. */
const sending = new WeakSet();

/**
 * @param {HTMLElement} form
 * @param {() => Promise<void>} send
 * @returns {Promise<void>} without calling `send` when the form is already being sent
 */
export async function submitOnce(form, send) {
  if (sending.has(form)) return;
  sending.add(form);
  const buttons = /** @type {HTMLButtonElement[]} */ ([...form.querySelectorAll('button:not([type=button])')])
    .filter((b) => !b.disabled);
  for (const button of buttons) button.disabled = true;
  try {
    await send();
  } finally {
    for (const button of buttons) button.disabled = false;
    sending.delete(form);
  }
}
