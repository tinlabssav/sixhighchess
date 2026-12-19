// The visible part of the screen, for windows and bottom sheets that hold a text field (tester feedback, December
// 2026). On phones the on-screen keyboard either shrinks the layout viewport ("resizes-content", older Firefox for
// Android) or only the visual viewport ("resizes-visual", Chrome for Android and Safari): then a sheet fixed to the
// bottom of the layout viewport stays behind the keyboard. 100dvh does not follow the keyboard in either mode.
// So the page keeps two custom properties on <html>, from window.visualViewport:
//   --vvh    the visible height in CSS px     --vvtop  how far the visible part is scrolled down the layout viewport
// The CSS places every window (.overlay) on exactly that area and caps the window (.card) at its height; the card's
// height otherwise comes from its content, and it scrolls instead of clipping. After every change (keyboard shown or
// hidden, rotation, focus moving in or out of a field) the focused field is scrolled into view inside its card.
// Pinch zoom (scale > 1) is ignored: then the layout viewport is used, as without the API.

/** The visible area from a visualViewport-like object and the window size: {height, top} in CSS px. */
export function visibleArea(vv, innerHeight) {
  if (!vv || !(vv.height > 0) || (vv.scale && vv.scale > 1.01)) return { height: innerHeight, top: 0 };
  return { height: vv.height, top: Math.max(0, vv.offsetTop || 0) };
}

/** Scrolls the card holding the focused field so that the field is visible (below a sticky title row). */
export function revealFocused(doc) {
  const el = doc.activeElement;
  if (!el || !el.matches || !el.matches('input, textarea, select')) return;
  const card = el.closest('.overlay .card');
  if (!card || card.scrollHeight <= card.clientHeight) return;
  const c = card.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const head = card.querySelector('.cardhead');
  const headH = head && getComputedStyle(head).position === 'sticky' ? head.getBoundingClientRect().height : 0;
  if (r.top < c.top + headH) card.scrollTop -= c.top + headH - r.top + 8;
  else if (r.bottom > c.bottom) card.scrollTop += r.bottom - c.bottom + 8;
}

/** Starts keeping --vvh and --vvtop up to date. */
export function watchViewport(win, doc) {
  const root = doc.documentElement;
  let frame = 0;
  const apply = () => {
    frame = 0;
    const a = visibleArea(win.visualViewport, win.innerHeight);
    root.style.setProperty('--vvh', `${Math.round(a.height * 100) / 100}px`);
    root.style.setProperty('--vvtop', `${Math.round(a.top * 100) / 100}px`);
    revealFocused(doc);
  };
  const schedule = () => {
    if (!frame) frame = win.requestAnimationFrame(apply);
  };
  // the keyboard opens and closes with an animation, and some browsers report the end late: look again after it
  const settle = () => {
    schedule();
    setTimeout(schedule, 250);
    setTimeout(schedule, 600);
  };
  if (win.visualViewport) {
    win.visualViewport.addEventListener('resize', schedule);
    win.visualViewport.addEventListener('scroll', schedule);
  }
  win.addEventListener('resize', schedule);
  win.addEventListener('orientationchange', settle);
  doc.addEventListener('focusin', settle);
  doc.addEventListener('focusout', settle);
  apply();
}
