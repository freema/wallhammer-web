// Text that changes while a picture runs: a clock, a speed, a score.

/**
 * A setter for the text of an element, for text that changes every frame. It writes only what is new, and into the one
 * text node it keeps: `textContent` swaps the node each time, after which a page whose styles use `:has()` works out
 * the styles of all its elements again (20 ms a frame on a phone, for a clock). Give the element a fixed size and
 * `contain: strict` too, so new text lays out nothing around it.
 */
export function liveText(element: HTMLElement): (text: string) => void {
  const node = element.ownerDocument.createTextNode('');
  element.replaceChildren(node);
  let shown = '';
  return (text) => {
    if (text === shown) return;
    shown = text;
    node.data = text;
  };
}
