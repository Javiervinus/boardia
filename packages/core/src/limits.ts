export const LIMITS = {
  title: 200,
  note: 280,
  blockReason: 200,
  evidence: 500,
  shortText: 500,
  alt: 300,
  document: 200_000,
} as const;

/** As the system shows the size of a file: a thousand, not 1024. */
const MB = 1_000_000;

/** Upload limits in bytes. The server can override each one in its config file. */
export const UPLOAD_LIMITS = {
  video: 200 * MB,
  image: 25 * MB,
  html: 2 * MB,
  file: 200 * MB,
  logo: 1 * MB,
  storageWarning: 20_000 * MB,
};
export type UploadLimits = typeof UPLOAD_LIMITS;

export const PAIRING_MINUTES = 10;
/** A key taken away by mistake can come back for this long. */
export const REVOKE_UNDO_MS = 60_000;
export const PAIRING_ATTEMPTS = 5;
