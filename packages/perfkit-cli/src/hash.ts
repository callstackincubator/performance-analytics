import { createHash } from 'node:crypto';

export function sha(input: unknown): string {
  return createHash('sha256').update(typeof input === 'string' ? input : JSON.stringify(input)).digest('hex');
}

export function seedOf(text: string): number {
  return parseInt(sha(text).slice(0, 8), 16);
}
