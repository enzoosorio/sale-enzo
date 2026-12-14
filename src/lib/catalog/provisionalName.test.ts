import { describe, expect, it } from "vitest";
import { basicColorName, garmentType, provisionalName } from "./provisionalName";

describe("basicColorName", () => {
  it.each([
    ["#0a0a0a", "negro"],
    ["#222222", "negro"],
    ["#fafafa", "blanco"],
    ["#8a8a8a", "gris"],
    ["#c1121f", "rojo"],
    ["#f77f00", "naranja"],
    ["#ffd60a", "amarillo"],
    ["#2d6a4f", "verde"],
    ["#8ecae6", "celeste"],
    ["#1d4ed8", "azul"],
    ["#14213d", "azul marino"],
    ["#7b2cbf", "morado"],
    ["#ff69b4", "rosado"],
    ["#6f4518", "marrón"],
    ["#d6c6a5", "beige"],
  ])("names %s as %s", (hex, name) => {
    expect(basicColorName(hex)).toBe(name);
  });

  it("returns null without a valid hex", () => {
    expect(basicColorName(null)).toBeNull();
    expect(basicColorName("red")).toBeNull();
  });
});

describe("provisionalName", () => {
  it("singularizes the garment type", () => {
    expect(garmentType("Polos manga corta")).toBe("Polo");
    expect(garmentType("Pantalones y Joggers")).toBe("Pantalón");
    expect(garmentType("Shorts de fútbol")).toBe("Short");
    expect(garmentType("Poleras con capucha")).toBe("Polo");
  });

  it("composes type, brand and color", () => {
    expect(provisionalName({ subcategoryName: "Polos manga corta", brand: "Nike", colorHex: "#1d4ed8" })).toBe("Polo Nike azul");
    expect(provisionalName({ subcategoryName: "Polos manga corta", brand: null, colorHex: "#8a8a8a" })).toBe("Polo gris");
  });

  it("agrees the color with a feminine garment", () => {
    expect(provisionalName({ subcategoryName: "Casacas para lluvia", brand: "Adidas", colorHex: "#0a0a0a" })).toBe("Casaca Adidas negra");
  });

  it("suggests nothing without a type, or with the type alone", () => {
    expect(provisionalName({ subcategoryName: null, brand: "Nike", colorHex: "#1d4ed8" })).toBeNull();
    expect(provisionalName({ subcategoryName: "Polos", brand: null, colorHex: null })).toBeNull();
  });
});
