/** The only list of times in the app. Springs are [response in seconds, damping]; damping 1 does not overshoot. */
export type SpringTuning = readonly [response: number, damping: number];

export const SPRING = {
  /** A card goes somewhere else by itself. */
  travel: [0.52, 0.86],
  /** Neighbours make room, a card or a picture opens. */
  room: [0.36, 1],
  /** Something leaves the hand. */
  hand: [0.3, 0.9],
  /** Closing, and making room under the hand. */
  quick: [0.24, 1],
} as const satisfies Record<string, SpringTuning>;

/** React and fade, change and arrive, cross the window. */
export const MS = { short: 140, mid: 220, long: 320 } as const;

/** A card rises before it leaves: in the catch-up, and on its own. Seconds. */
export const LIFT = { series: 0.14, alone: 0.34 } as const;

export const EASE = { out: 'cubic-bezier(.23,1,.32,1)', move: 'cubic-bezier(.32,.72,0,1)' } as const;

/** The catch-up of the board: time between cards, before the first one and after the last one. */
export const CATCH_UP = { gap: 300, lead: 520, end: 900 } as const;

/** How long the words that someone else just wrote stay lit. */
export const GLOW = 4200;
