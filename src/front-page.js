// The front page: its boxes (the daily puzzle card first) and the rule for the "Your name" window. Pure (no DOM), tested under plain Node.

/** The front page boxes, in order. online: needs the server (left out in the offline single file). */
export const HOME_BOXES = [
  { id: 'daily', online: false },
  { id: 'classic', online: true },
  { id: 'marathon', online: true },
  { id: 'puzzles', online: false },
  { id: 'rush', online: false },
  { id: 'computer', online: false },
  { id: 'local', online: false },
];

/**
 * The "Your name" window on opening the front page. true: it is shown only until the browser has a confirmed name
 * (saved in the window or in Settings, or the window dismissed once: `nameSeen` in the saved settings).
 * false would show it on every visit to the front page.
 */
export const NAME_POPUP_FIRST_VISIT_ONLY = true;

/**
 * Whether to show the "Your name" window now. Never when the page was opened through a link to something (a game or
 * its replay at /g/<id>, a puzzle, the admin page) or while a game is in progress (a restored game).
 */
export function namePopupWanted({ nameSeen = false, deepLink = false, gameInProgress = false } = {}) {
  if (deepLink || gameInProgress) return false;
  return NAME_POPUP_FIRST_VISIT_ONLY ? !nameSeen : true;
}
