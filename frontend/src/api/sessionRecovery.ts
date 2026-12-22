import { ApiError } from "./client";
import type { SessionDTO } from "./types";

const key = "ecommerce-advisory-session-id";

export function savedSessionId(): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function rememberSession(id: string | null): void {
  try {
    if (id) window.sessionStorage.setItem(key, id);
    else window.sessionStorage.removeItem(key);
  } catch {
    // The conversation still works in memory when browser storage is disabled.
  }
}

export type Recovery =
  | { status: "restored"; session: SessionDTO }
  | { status: "expired" | "unavailable" | "cancelled" };

export async function recoverSession(
  load: () => Promise<SessionDTO>,
  signal: AbortSignal,
): Promise<Recovery> {
  try {
    const session = await load();
    if (signal.aborted) return { status: "cancelled" };
    // A proxy can return its HTML fallback with status 200 during a restart.
    if (!session?.session_id || !Array.isArray(session.turns) || !session.active_model?.model) {
      return { status: "unavailable" };
    }
    return { status: "restored", session };
  } catch (error) {
    if (signal.aborted) return { status: "cancelled" };
    if (error instanceof ApiError && error.status === 404) return { status: "expired" };
    return { status: "unavailable" };
  }
}
