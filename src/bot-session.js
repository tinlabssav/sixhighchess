import { LocalSession } from './session.js';
import { BOT_LEVEL_IDS } from './bot.js';

/**
 * A local game against the computer (milestone 8). Pure like LocalSession: no DOM, no worker, no timers. The page asks
 * the bot (in a Web Worker) for a move when `botToMove` is true and plays it with submitBot.
 *
 * Differences from a hot-seat LocalSession:
 *  - localPlayer is the human's colour: canMove is true only for it, and submit refuses moves for the computer;
 *  - moves are played only from the newest position (looking back at an earlier one does not cut the history);
 *  - undo is a take-back, like online: it removes the human's last move together with the computer's reply
 *    (and puts the clocks back as they were before the human's move); there is no redo.
 */
export class BotSession extends LocalSession {
  /**
   * @param config   engine config
   * @param options  { clock, now, before, moves (LocalSession), human: 'r' | 'w', level: one of BOT_LEVEL_IDS }
   */
  constructor(config = {}, options = {}) {
    super(config, options);
    this.human = options.human === 'w' ? 'w' : 'r';
    this.bot = this.human === 'r' ? 'w' : 'r';
    this.level = BOT_LEVEL_IDS.includes(options.level) ? options.level : 'medium';
    this.vsBot = true;
  }

  get localPlayer() {
    return this.human;
  }

  /** The live game waits for the computer's move. */
  get botToMove() {
    const live = this._ended || this.states[this.states.length - 1];
    return !live.result && live.turn === this.bot;
  }

  /** The newest position (the one the computer thinks about, whichever position is shown). */
  get liveState() {
    return this.states[this.states.length - 1];
  }

  canMove(color) {
    if (this.viewing) return false;
    return super.canMove(color);
  }

  submit(move) {
    if (this.viewing) return { ok: false, code: 'VIEWING', error: 'Return to the latest position to play.' };
    if (this.state.turn !== this.human) return { ok: false, code: 'NOT_YOUR_TURN', error: 'The computer is to move.' };
    return super.submit(move);
  }

  /** Plays the computer's move in the newest position. */
  submitBot(move) {
    if (this._ended || this.liveState.turn !== this.bot) return { ok: false, code: 'NOT_YOUR_TURN', error: 'Not the computer\'s turn.' };
    this.index = this.states.length - 1;
    return super.submit(move);
  }

  /** Index of the state just before the human's last move in this game, or -1 if the human has not moved. */
  _takeBackTarget() {
    for (let i = this.states.length - 1; i > this.base; i--) {
      if (this.states[i].last.player === this.human) return i - 1;
    }
    return -1;
  }

  get canUndo() {
    return this._takeBackTarget() >= 0;
  }

  get canRedo() {
    return false;
  }

  redo() {
    return false;
  }

  undo() {
    const target = this._takeBackTarget();
    if (target < 0) return false;
    this._ended = null;
    this.states.length = target + 1;
    this.index = target;
    if (this.clock) {
      this._snaps.length = target + 1;
      this.clock.restore(this._snaps[target], this._now());
      if (this.states[target].result) this.clock.stop(this._now());
    }
    this._emit();
    return true;
  }
}
