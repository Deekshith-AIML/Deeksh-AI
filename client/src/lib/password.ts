/**
 * src/lib/password.ts
 * -------------------
 * Client-side password policy for sign-up: minimum 8 characters with at
 * least one letter and one number. Pure helpers driving the live
 * strength meter + submit gating in AuthForm (server/Supabase remain
 * the authority — this is pre-submit UX, never a security boundary).
 */

export interface PasswordChecks {
  minLength: boolean;
  hasLetter: boolean;
  hasDigit: boolean;
  /** All requirements satisfied. */
  strong: boolean;
}

export function passwordChecks(password: string): PasswordChecks {
  const minLength = password.length >= 8;
  const hasLetter = /[A-Za-z]/.test(password);
  const hasDigit = /\d/.test(password);
  return { minLength, hasLetter, hasDigit, strong: minLength && hasLetter && hasDigit };
}

/** 0–3 requirements met (drives the strength meter width/color). */
export function passwordStrengthScore(password: string): number {
  const c = passwordChecks(password);
  return Number(c.minLength) + Number(c.hasLetter) + Number(c.hasDigit);
}
