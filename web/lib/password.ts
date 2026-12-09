/** The same password rules as server/app/auth.py (password_problems); the server checks again. */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export interface Check { label: string; ok: boolean }

export function passwordChecks(pw: string, email = "", name = ""): Check[] {
  const low = pw.toLowerCase();
  const local = email.split("@")[0].toLowerCase();
  const parts = [local, ...name.toLowerCase().replace(/\./g, " ").split(/\s+/)].filter((w) => w.length >= 3);
  return [
    { label: `${PASSWORD_MIN}-${PASSWORD_MAX} characters`, ok: pw.length >= PASSWORD_MIN && pw.length <= PASSWORD_MAX },
    { label: "An uppercase letter (A-Z)", ok: /[A-Z]/.test(pw) },
    { label: "A lowercase letter (a-z)", ok: /[a-z]/.test(pw) },
    { label: "A number (0-9)", ok: /[0-9]/.test(pw) },
    { label: "A symbol such as ! @ # $ % - _", ok: /[^A-Za-z0-9\s]/.test(pw) },
    { label: "Not your email name or your name", ok: !!pw && !parts.some((w) => low.includes(w)) },
  ];
}

/** 0-4: how strong the password looks (for the meter only; the rules above decide). */
export function strength(pw: string): number {
  if (!pw) return 0;
  let s = 0;
  if (pw.length >= PASSWORD_MIN) s++;
  if (pw.length >= 14) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/[0-9]/.test(pw) && /[^A-Za-z0-9\s]/.test(pw)) s++;
  return s;
}
