import { describe, expect, it } from "vitest";

import {
  activeCallHref,
  isActiveCallPath,
} from "@/lib/video/active-call-path";

describe("active call path helpers", () => {
  it("builds cabinet call hrefs", () => {
    expect(activeCallHref("teacher", "c1")).toBe("/kafedra/calls/c1");
    expect(activeCallHref("student", "c2")).toBe("/auditoria/calls/c2");
  });

  it("detects the active call page vs other cabinet routes", () => {
    expect(isActiveCallPath("/kafedra/calls/abc", "teacher", "abc")).toBe(true);
    expect(isActiveCallPath("/kafedra/homework", "teacher", "abc")).toBe(false);
    expect(isActiveCallPath("/kafedra/calls", "teacher", "abc")).toBe(false);
    expect(isActiveCallPath("/auditoria/calls/abc", "student", "abc")).toBe(
      true
    );
    expect(isActiveCallPath("/auditoria/theory", "student", "abc")).toBe(false);
  });
});
