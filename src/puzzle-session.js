import { legalMoves, applyMove, parseMove, formatMove, newGame } from './engine.js';
import { PuzzlePlay, puzzleConfig, puzzleMoves } from './puzzles.js';

/**
 * PuzzleSession: one puzzle on the board, with the same interface as LocalSession (see session.js), so the page draws
 * it and takes moves the same way. The player moves the puzzle's side only. A right move (checked by the shared solver,
 * src/puzzles.js PuzzlePlay) stays on the board and the defender's reply follows (the page calls playReply after a
 * short pause, so it is seen). A wrong move stays on the board too (phase 'wrong') while the page works out the
 * opponent's answer (puzzles.js puzzleRefutation, in the worker: `wrongMove` holds what it needs); the page then calls
 * refute(result), which plays the answer, if any (phase 'refuted'). From there the player steps through the moves,
 * takes a hint or the solution (both go back to the position before the wrong move), or starts again (restart).
 *
 * Extra members: puzzle, side, phase ('play' | 'reply' | 'wrong' | 'refuted' | 'solved' | 'shown'), attempts (wrong
 * moves in this visit), refutation (the result shown in phase 'refuted'), hint() (two steps: first the goal, then the
 * tower to move), hintLevel, goalShown, hintSquare, hintSteps, revealStep() (Show solution), firstTry (solved without a
 * wrong move, the second hint or the solution).
 * Pure: no DOM, no timers. Positions before the puzzle position are not shown: index 0 is the puzzle position.
 *
 * Opening animation: `introState` is the position one move before the puzzle position (the empty starting board when
 * the stored game has one move; null when it has none). The page calls startIntro() when a puzzle opens: `state` is then
 * the earlier position (intro 'before') and no move is allowed. introMove() switches to the puzzle position (intro
 * 'move': the page animates the opponent's last move), and endIntro() lets the player move (intro null). skipIntro()
 * jumps straight to the end. The timing is the page's; restart() (Try again) never replays the animation.
 */
export class PuzzleSession {
  constructor(puzzle) {
    this.puzzle = puzzle;
    this.play = new PuzzlePlay(puzzle);
    this.side = puzzle.side;
    this.states = [this.play.start];
    this.index = 0;
    this.phase = 'play';
    this.attempts = 0;
    this.hintLevel = 0; // hint steps taken: 0 none, 1 the goal is shown, 2 the tower to move was shown
    this.hintSquare = null;
    this.revealed = false;
    this.wrongMove = null; // {played, move}: the moves before the wrong move and the wrong move (notation)
    this.refutation = null; // phase 'refuted': {kind, move?} (puzzles.js puzzleRefutation), or {kind: 'none'}
    this.finished = null; // showFinished: {firstTry}, the puzzle opened in its finished state (the solved daily puzzle)
    this.intro = null; // the opening animation: null (not playing), 'before' (earlier position shown) or 'move'
    this._introState = undefined;
    this._subs = new Set();
  }

  /** The position one move before the puzzle position (computed when first asked), or null if there is none. */
  get introState() {
    if (this._introState === undefined) {
      const moves = puzzleMoves(this.puzzle);
      if (!moves.length) this._introState = null;
      else {
        let s = newGame(puzzleConfig(this.puzzle));
        for (const m of moves.slice(0, -1)) s = applyMove(s, m);
        this._introState = s;
      }
    }
    return this._introState;
  }

  /** Starts the opening animation (earlier position shown). False if there is no earlier position. */
  startIntro() {
    if (!this.introState || this.index !== 0 || this.states.length !== 1) return false;
    this.intro = 'before';
    this._emit();
    return true;
  }

  /** The opponent's last move: the puzzle position is shown (the page animates it); moves still wait for endIntro. */
  introMove() {
    if (this.intro !== 'before') return false;
    this.intro = 'move';
    this._emit();
    return true;
  }

  /** The end of the opening animation: the player may move. */
  endIntro() {
    if (this.intro === null) return false;
    this.intro = null;
    this._emit();
    return true;
  }

  /** A tap or key during the animation: straight to the puzzle position, ready to move. */
  skipIntro() {
    return this.endIntro();
  }

  get state() {
    if (this.intro === 'before') return this.introState;
    return this.states[this.index];
  }

  get finalState() {
    return this.states[this.states.length - 1];
  }

  get config() {
    return this.states[0].config;
  }

  get localPlayer() {
    return this.side;
  }

  get ready() {
    return true;
  }

  get timed() {
    return false;
  }

  get clock() {
    return null;
  }

  get timeControl() {
    return null;
  }

  get viewing() {
    return this.index !== this.states.length - 1;
  }

  get moves() {
    return this.states.slice(1).map((s) => s.last);
  }

  get canUndo() {
    return false;
  }

  get canRedo() {
    return false;
  }

  get solved() {
    return this.phase === 'solved';
  }

  /**
   * Solved with no wrong move, no second hint and without showing the solution. The first hint only tells the goal,
   * which the page used to show from the start, so it does not count against the first try.
   */
  get firstTry() {
    if (this.finished) return this.finished.firstTry;
    return this.solved && this.attempts === 0 && this.hintLevel < 2 && !this.revealed;
  }

  /** The puzzle's goal may be shown: after the first hint, or once the puzzle is solved or its solution shown. */
  get goalShown() {
    return this.hintLevel >= 1 || this.phase === 'solved' || this.phase === 'shown';
  }

  /** Hint steps used, as kept in the progress (puzzles.js PUZZLE_HINT_STEPS): 0, 1 (goal), 2 (tower) or 3 (solution). */
  get hintSteps() {
    return this.revealed ? 3 : this.hintLevel;
  }

  timeLeft() {
    return null;
  }

  canMove(color) {
    return this.intro === null && this.phase === 'play' && !this.viewing && color === this.side && !this.state.result;
  }

  legalMoves() {
    return this.canMove(this.state.turn) ? legalMoves(this.state) : [];
  }

  /**
   * The player's move. {ok: true, right: true}: it is right (the reply is due: phase 'reply', or the puzzle is solved);
   * {ok: true, right: false}: it is wrong (phase 'wrong' until refute()); {ok: false, code}: not a legal move now.
   */
  submit(input) {
    if (!this.canMove(this.state.turn)) return { ok: false, code: 'NOT_YOUR_TURN', error: 'Not now.' };
    let move;
    let next;
    try {
      move = typeof input === 'string' ? parseMove(this.state, input) : input;
      next = applyMove(this.state, move);
    } catch (e) {
      return { ok: false, code: e.code || 'MALFORMED', error: e.message };
    }
    const res = this.play.check(move);
    this.hintSquare = null;
    if (!res.ok) {
      this.attempts++;
      this.wrongMove = { played: this.play.played.slice(), move: formatMove(this.state, move) };
      this.states.push(next);
      this.index = this.states.length - 1;
      this.phase = 'wrong';
      this._emit();
      return { ok: true, right: false, why: res.why };
    }
    this.states.push(this.play.state);
    this.index = this.states.length - 1;
    this.phase = this.play.solved ? 'solved' : 'reply';
    this._emit();
    return { ok: true, right: true };
  }

  /**
   * The opponent's answer to the wrong move (puzzles.js puzzleRefutation's result, or {kind: 'none'} when it could not
   * be found in time): a reply is played on the board; the phase becomes 'refuted'. Returns the reply or null.
   */
  refute(result) {
    if (this.phase !== 'wrong') return null;
    const r = result && typeof result.kind === 'string' ? result : { kind: 'none' };
    let reply = null;
    if (r.kind === 'reply') {
      try {
        const st = this.finalState;
        const next = applyMove(st, parseMove(st, r.move));
        this.states.push(next);
        reply = r.move;
      } catch (e) {
        reply = null; // not a legal move here (cannot happen): shown as no answer
      }
    }
    this.refutation = reply || r.kind !== 'reply' ? r : { kind: 'none' };
    this.index = this.states.length - 1;
    this.phase = 'refuted';
    this._emit();
    return reply;
  }

  /** How many of the player's moves on the board so far were right (the defender's replies not counted). */
  get rightMoves() {
    return Math.ceil(this.play.played.length / 2);
  }

  /**
   * Back to the position before the wrong move (and its answer), with the right moves before it kept: "Try this move
   * again", and also the first step of the second hint and of Show solution. The wrong move still counts in attempts.
   */
  backToPlay() {
    if (this.phase !== 'wrong' && this.phase !== 'refuted') return;
    this.states.length = this.play.played.length + 1;
    this.wrongMove = null;
    this.refutation = null;
    this.index = this.states.length - 1;
    this.phase = 'play';
    this._emit();
  }

  /** Try again: the puzzle from its starting position. Wrong moves and hints used so far still count. */
  restart() {
    this.intro = null;
    this.play = new PuzzlePlay(this.puzzle);
    this.states = [this.play.start];
    this.index = 0;
    this.phase = 'play';
    this.hintSquare = null;
    this.wrongMove = null;
    this.refutation = null;
    this._emit();
  }

  /**
   * Opens the puzzle in its finished state (the daily puzzle, already solved or its solution seen): the stored solution
   * is on the board and in the move list, at its last position, and nothing is left to play. `solved`: the phase is
   * 'solved', else 'shown' (the solution was shown). False, changing nothing, if the solution does not play through.
   */
  showFinished({ solved = true, firstTry = false } = {}) {
    const play = new PuzzlePlay(this.puzzle);
    const states = [play.start];
    while (!play.solved && !play.state.result) {
      const yours = play.state.turn === this.side;
      const notation = yours ? play.lineMove() || play.solutionMove() : null;
      if (yours ? !notation || !play.check(notation).ok : play.reply() === null) return false;
      states.push(play.state);
    }
    this.play = play;
    this.states = states;
    this.index = states.length - 1;
    this.intro = null;
    this.finished = { firstTry: Boolean(solved && firstTry) };
    this.revealed = !solved;
    this.phase = solved ? 'solved' : 'shown';
    this._emit();
    return true;
  }

  /** Plays the defender's reply (best defence: the main line's, or the solver's off it). */
  playReply() {
    if (this.phase !== 'reply') return null;
    const m = this.play.reply();
    if (m === null) return null;
    this.states.push(this.play.state);
    this.index = this.states.length - 1;
    if (this.phase === 'reply') this.phase = 'play';
    this._emit();
    return m;
  }

  /**
   * The next hint step. The first shows the goal ({goal: true}; any time before the end); the second highlights the
   * tower the next solving move starts from ({from}) or says to place a disk ({place: true}), only when it is the
   * player's turn. Null when there is nothing more to give now.
   */
  hint() {
    if (this.phase === 'solved' || this.phase === 'shown') return null;
    if (this.hintLevel === 0) {
      this.hintLevel = 1;
      this._emit();
      return { goal: true };
    }
    if (this.phase === 'refuted') this.backToPlay();
    if (this.phase !== 'play') return null;
    this.hintLevel = 2;
    this.hintSquare = this.play.hint();
    this._emit();
    return this.hintSquare;
  }

  /**
   * Show solution: from now on the puzzle counts as not solved. Each call plays the next move of the solution (the
   * solver's move, then the defender's reply); returns the move, or null at the end.
   */
  revealStep() {
    if (this.phase === 'wrong' || this.phase === 'refuted') this.backToPlay();
    if (this.phase === 'solved' && !this.revealed) return null;
    this.revealed = true;
    this.hintSquare = null;
    this.index = this.states.length - 1;
    if (this.play.solved || this.state.result) {
      this.phase = 'shown';
      this._emit();
      return null;
    }
    this.phase = 'shown';
    const st = this.play.state;
    if (st.turn === this.side) {
      const notation = this.play.lineMove() || this.play.solutionMove();
      if (!notation) return null;
      const r = this.play.check(notation);
      if (!r.ok) return null;
    } else {
      this.play.reply();
    }
    this.states.push(this.play.state);
    this.index = this.states.length - 1;
    this._emit();
    return this.state.last.notation;
  }

  /** True while Show solution has more moves to play. */
  get revealMore() {
    return this.revealed && !this.play.solved && !this.state.result;
  }

  undo() {
    return false;
  }

  redo() {
    return false;
  }

  tick() {
    return false;
  }

  resign() {
    return false;
  }

  pause() {}

  resume() {}

  goto(i) {
    if (this.intro !== null) return;
    if (this.phase === 'wrong' || this.phase === 'reply') return;
    const j = Math.max(0, Math.min(this.states.length - 1, i));
    if (j === this.index) return;
    this.index = j;
    this._emit();
  }

  subscribe(fn) {
    this._subs.add(fn);
    return () => this._subs.delete(fn);
  }

  _emit() {
    for (const fn of this._subs) fn(this);
  }
}
