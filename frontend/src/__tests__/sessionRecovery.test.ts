import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { recoverSession, rememberSession, savedSessionId } from "../api/sessionRecovery";

describe("session recovery", () => {
  it.each([
    [new ApiError("Expired", 404), "expired"],
    [new ApiError("Overloaded", 503), "unavailable"],
    [new TypeError("Network unavailable"), "unavailable"],
  ] as const)("handles %s", async (error, status) => {
    const result = await recoverSession(() => Promise.reject(error), new AbortController().signal);
    expect(result).toEqual({ status });
  });

  it("ignores a late 404 after cancellation", async () => {
    const controller = new AbortController();
    const result = recoverSession(() => Promise.reject(new ApiError("Expired", 404)), controller.signal);
    controller.abort();
    expect(await result).toEqual({ status: "cancelled" });
  });

  it("can operate without browser storage", () => {
    expect(savedSessionId()).toBeNull();
    expect(() => rememberSession("temporary")).not.toThrow();
  });
});
