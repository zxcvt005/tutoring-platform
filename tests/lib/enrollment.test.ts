import { describe, expect, it } from "vitest";

import {
  ENROLLMENT_PLACEHOLDER_NAME,
  isEnrollmentPlaceholderName,
  provisionalEnrollmentUserName,
} from "@/lib/students/enrollment";

describe("enrollment placeholder helpers", () => {
  it("detects technical placeholder names", () => {
    expect(isEnrollmentPlaceholderName(ENROLLMENT_PLACEHOLDER_NAME)).toBe(true);
    expect(isEnrollmentPlaceholderName("  ")).toBe(true);
    expect(isEnrollmentPlaceholderName("Иван")).toBe(false);
  });

  it("builds provisional user names without copying the placeholder", () => {
    expect(
      provisionalEnrollmentUserName({
        inviteLabel: "  Анна  ",
        email: "anna@example.com",
      })
    ).toBe("Анна");
    expect(
      provisionalEnrollmentUserName({
        inviteLabel: ENROLLMENT_PLACEHOLDER_NAME,
        email: "student42@example.com",
      })
    ).toBe("student42");
    expect(
      provisionalEnrollmentUserName({
        inviteLabel: null,
        email: "plain@example.com",
      })
    ).toBe("plain");
  });
});
