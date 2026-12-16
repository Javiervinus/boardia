/** The only place to change the product name or the command. Everything else reads it from here. */
export const BRAND = {
  name: 'Boardia',
  command: 'boardia',
  /** Older names of the command. A computer has them only if it asks: `scripts/install-cli.ts --alias bb`. */
  aliases: ['bb', 'tb'],
  /** Name of the skill folder and of its `name:`. */
  skill: 'boardia',
} as const;

export const APP_VERSION = '0.17.0';
