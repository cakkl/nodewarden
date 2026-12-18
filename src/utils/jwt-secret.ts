import { LIMITS } from '../config/limits';

export type JwtUnsafeReason = 'missing' | 'too_short' | null;

/** JWT_SECRET 是否缺失或过短；`null` 表示可用。 */
export function jwtSecretUnsafeReason(env: { JWT_SECRET?: string }): JwtUnsafeReason {
  const secret = (env.JWT_SECRET || '').trim();
  if (!secret) return 'missing';
  if (secret.length < LIMITS.auth.jwtSecretMinLength) return 'too_short';
  return null;
}
