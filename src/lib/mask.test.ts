import { describe, expect, it } from "vitest";
import { maskAccountNumber, maskEmail, maskPhone } from "./mask";

describe("masking", () => {
  it("masks phone numbers", () => {
    expect(maskPhone("+2348012345678")).toBe("+234801****678");
    expect(maskPhone("123")).toBe("***");
  });
  it("masks meter / smartcard numbers", () => {
    expect(maskAccountNumber("45012345678")).toBe("*******5678");
  });
  it("masks emails", () => {
    expect(maskEmail("ada.obi@example.com")).toBe("a***@example.com");
    expect(maskEmail("bad")).toBe("***");
  });
});
