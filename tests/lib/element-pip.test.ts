import { describe, expect, it } from "vitest";

import {
  isElementPipActive,
  isElementPipSupported,
} from "@/lib/video/element-pip";

describe("element picture-in-picture helpers", () => {
  it("reports unsupported in the Node test environment", () => {
    expect(isElementPipSupported()).toBe(false);
    expect(isElementPipActive()).toBe(false);
  });
});
