/** Every colour of the app. The same names become CSS variables (`onInk` is `--on-ink`) and feed other clients. */
export const light = {
  win: '#ecedea',
  card: '#ffffff',
  sunk: '#e1e3de',
  /** Behind new words. */
  ins: 'rgb(23 26 22 / 0.11)',
  hover: '#e3e5e0',
  line: '#d9dbd5',
  edge: '#bfc2ba',
  text: '#171a16',
  text2: '#545850',
  text3: '#5f635b',
  code: '#eeefec',
  // «Dónde quedaste» is a tone a step below the window with dark words: still the first thing seen, never a black block.
  ink: '#d8dcd3',
  onInk: '#171a16',
  onInk2: '#4f5349',
  inkHover: '#cdd2c7',
  btn: '#f5f6f3',
  onBtn: '#171a16',
  solid: '#171a16',
  onSolid: '#f5f6f3',
  solidHover: '#262a24',
  warn: '#865000',
  late: '#b02a1c',
  lateInk: '#ffb3a6',
  shade: '0 2px 5px rgb(23 26 22 / .1), 0 14px 30px -8px rgb(23 26 22 / .3)',
  red: '#b3382c',
  ochre: '#8a5a00',
  green: '#2f7036',
  blue: '#2c63b0',
  violet: '#6f4bb0',
  pink: '#a83a78',
};

export const dark: Record<keyof typeof light, string> = {
  win: '#1b1d1a',
  card: '#2a2d28',
  sunk: '#151714',
  ins: 'rgb(241 242 238 / 0.17)',
  hover: '#252823',
  line: '#363a33',
  edge: '#4a4f46',
  text: '#f1f2ee',
  text2: '#b3b7ad',
  text3: '#9fa399',
  code: '#1f221d',
  // «Dónde quedaste» stays in front with a surface a step above the cards, not a light block.
  ink: '#31352f',
  onInk: '#f1f2ee',
  onInk2: '#b6baaf',
  inkHover: '#3a3e37',
  btn: '#171a16',
  onBtn: '#f5f6f3',
  solid: '#f1f2ee',
  onSolid: '#171a16',
  solidHover: '#3a3e37',
  warn: '#efb45c',
  late: '#ff9d8f',
  lateInk: '#ffb3a6',
  shade: '0 2px 5px rgb(0 0 0 / .4), 0 16px 32px -8px rgb(0 0 0 / .7)',
  red: '#ff9d8f',
  ochre: '#efb45c',
  green: '#8fcf8f',
  blue: '#94bdf7',
  violet: '#c3a9f5',
  pink: '#f3a2cd',
};

/** How long a project has been quiet is read in the weight of its letters, from today to more than twenty days. */
export const weights = { w0: 660, w1: 580, w2: 450, w3: 370 };

export type Theme = 'light' | 'dark';
