import { Injectable } from '@nestjs/common';

/** Calls to the AI provider a student may cause in a window, whether they succeed or not: protects the quota. */
export const FEEDBACK_CALLS_PER_WINDOW = 5;
export const FEEDBACK_WINDOW_MS = 10 * 60 * 1000;

/** Kept in memory: it applies per server instance and restarts empty. */
@Injectable()
export class FeedbackAttempts {
  private readonly calls = new Map<string, number[]>();

  /** Reserves one call, or returns `false` when the student has none left in the window. */
  take(userId: string, now = Date.now()): boolean {
    const recent = (this.calls.get(userId) ?? []).filter((at) => at > now - FEEDBACK_WINDOW_MS);
    const allowed = recent.length < FEEDBACK_CALLS_PER_WINDOW;
    if (allowed) recent.push(now);
    this.calls.set(userId, recent);
    return allowed;
  }
}
