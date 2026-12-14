import { describe, expect, it } from "vitest";
import { batchBrands, brandFromText, completeBrands } from "./brand";
import type { ManifestPhoto } from "./manifest";

const photo = (brand: string | null, visibleText: string[] = []) => ({
  description: { view: "front", garmentType: "", mainColor: "", brand, visibleText, features: [] },
}) as unknown as ManifestPhoto;

describe("batchBrands", () => {
  it("lists each brand once, spelled the most common way", () => {
    const photos = [photo("Nike"), photo("NIKE"), photo("Nike"), photo("The North Face"), photo(null), photo("")];
    expect(batchBrands(photos).sort()).toEqual(["Nike", "The North Face"]);
  });
});

describe("brandFromText", () => {
  it("matches whole words, ignoring case and accents", () => {
    expect(brandFromText(["NIKE GOLF"], ["Nike", "Adidas"])).toBe("Nike");
    expect(brandFromText(["the north face"], ["The North Face"])).toBe("The North Face");
  });

  it("does not match inside another word", () => {
    expect(brandFromText(["NIKEISH", "ADIDASX"], ["Nike", "Adidas"])).toBeNull();
  });

  it("returns null when two brands appear", () => {
    expect(brandFromText(["NIKE", "ADIDAS"], ["Nike", "Adidas"])).toBeNull();
  });

  it("returns null when the text names no known brand", () => {
    expect(brandFromText(["Pop Tarts", "4"], ["Nike"])).toBeNull();
    expect(brandFromText([], ["Nike"])).toBeNull();
  });
});

describe("completeBrands", () => {
  it("fills an empty brand from the text that was read", () => {
    const shorts = photo(null, ["NIKE"]);
    expect(completeBrands([photo("Nike"), shorts])).toBe(1);
    expect(shorts.description?.brand).toBe("Nike");
  });

  it("keeps a brand the describer already gave", () => {
    const tee = photo("Adidas", ["NIKE"]);
    expect(completeBrands([photo("Nike"), tee])).toBe(0);
    expect(tee.description?.brand).toBe("Adidas");
  });

  it("never invents a brand the batch has not named", () => {
    const shorts = photo(null, ["NIKE"]);
    expect(completeBrands([photo("Adidas"), shorts])).toBe(0);
    expect(shorts.description?.brand).toBeNull();
  });

  it("skips photos without a description and is idempotent", () => {
    const shorts = photo(null, ["NIKE"]);
    const photos = [photo("Nike"), { description: null } as unknown as ManifestPhoto, shorts];
    expect(completeBrands(photos)).toBe(1);
    expect(completeBrands(photos)).toBe(0);
  });
});
