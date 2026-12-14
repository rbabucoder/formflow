import { z } from 'zod';

// The most-used passwords from public breach lists that would otherwise pass the length rule.
const COMMON = new Set([
  'password1', 'password12', 'password123', 'password1234', 'passw0rd123', 'qwerty1234', 'qwertyuiop', 'qwerty12345',
  '1234567890', '12345678910', '0123456789', '1q2w3e4r5t', '1qaz2wsx3edc', 'iloveyou123', 'welcome123', 'welcome@123',
  'admin12345', 'admin@1234', 'administrator', 'letmein123', 'football123', 'baseball123', 'princess123', 'sunshine123',
  'monkey12345', 'dragon12345', 'abc1234567', 'abcdefghij', 'trustno1234', 'superman123', 'india12345', 'india@1234',
  'password@123', 'password@1', 'p@ssw0rd123', 'changeme123', 'formflow123', 'aaaaaaaaaa', '1111111111', 'zxcvbnm123',
]);

export const PASSWORD_MIN = 10;

/** Returns why a password is too weak, or null if it's acceptable. */
export function passwordProblem(password: string, context: { email?: string; name?: string } = {}): string | null {
  if (password.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters`;
  if (password.length > 200) return 'Password is too long';
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'This password is too common. Choose something less guessable.';
  if (new Set(lower).size < 4) return 'Use a wider mix of characters';
  const local = context.email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && lower.includes(local)) return "Password can't contain your email address";
  const name = context.name?.trim().toLowerCase();
  if (name && name.length >= 4 && lower.includes(name.replace(/\s+/g, ''))) return "Password can't contain your name";
  return null;
}

export const newPasswordField = z.string().max(200, 'Password is too long');
