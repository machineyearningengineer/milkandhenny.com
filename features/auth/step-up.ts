/**
 * How recently an admin must have proved who they are. Strict is five minutes, for anything that
 * moves money, deletes, or changes who has access. Routine is an hour, for work on one guest.
 */
export type StepUpLevel = "strict" | "routine";

export type EnsureStepUpResult =
  | { ok: true; token: string }
  | { ok: false; cancelled: true; error?: undefined }
  | { ok: false; cancelled?: undefined; error: string };

export type EnsureStepUp = (level?: StepUpLevel) => Promise<EnsureStepUpResult>;
