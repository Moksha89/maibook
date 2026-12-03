import { describe, expect, it } from "vitest";

import { passwordSchema } from "./auth";
import { changePasswordSchema, createUserSchema } from "./user";

describe("password length only (8–128 characters, no complexity)", () => {
  it("accepts any 8-character string, including letters only", () => {
    expect(passwordSchema.safeParse("abcdefgh").success).toBe(true);
    expect(passwordSchema.safeParse("Abcd12!x").success).toBe(true);
  });
  it("rejects 7 characters with the visible message, and 129 as too long", () => {
    const short = passwordSchema.safeParse("abcdefg");
    expect(short.success).toBe(false);
    expect(short.error?.issues[0]?.message).toBe("Use at least 8 characters.");
    const long = passwordSchema.safeParse("a".repeat(129));
    expect(long.success).toBe(false);
    expect(long.error?.issues[0]?.message).toBe("Use no more than 128 characters.");
    expect(passwordSchema.safeParse("a".repeat(128)).success).toBe(true);
  });
  it("create user, edit-user reset and change password share the same rule; confirm-match and different-from-current stay", () => {
    const base = { displayName: "E2E", username: "e2e-pw", roleId: "11111111-1111-4111-8111-111111111111", maxDevices: "6" };
    expect(createUserSchema.safeParse({ ...base, password: "abcdefgh" }).success).toBe(true);
    expect(createUserSchema.safeParse({ ...base, password: "abcdefg" }).error?.flatten().fieldErrors.password).toEqual(["Use at least 8 characters."]);
    expect(changePasswordSchema.safeParse({ currentPassword: "oldpass1", newPassword: "abcdefgh", confirmPassword: "abcdefgh" }).success).toBe(true);
    expect(changePasswordSchema.safeParse({ currentPassword: "abcdefgh", newPassword: "abcdefgh", confirmPassword: "abcdefgh" }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ currentPassword: "oldpass1", newPassword: "abcdefgh", confirmPassword: "abcdxxxx" }).success).toBe(false);
  });
});
