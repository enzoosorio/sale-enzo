import { describe, expect, it, vi } from "vitest";
import type OpenAI from "openai";
import { auditCopy, buildCopyPrompt, generatePublicCopy, type CopyInput } from "./copywriter";

const input: CopyInput = {
  name: "Polo Nike New York Voit 69",
  brand: "Nike",
  size: "S",
  gender: "male",
  also_unisex: false,
  fit: "regular",
  fits_like_min: null,
  fits_like_max: null,
  metadata: { team: "New York", player: "Voit" },
  condition_score: 9,
  specs_raw: null,
  defects: [{ type: "hole", zone: "manga", severity: "minimal", note: "huequito" }],
};

describe("copywriter", () => {
  it("prompt carries every defect to the model", () => {
    expect(buildCopyPrompt(input)).toContain("agujero en manga (mínimo): huequito");
  });

  it("leaves the condition note empty when neither condition nor defects are known", async () => {
    const content = JSON.stringify({ description: "Polo Nike.", condition_note: "En muy buen estado." });
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content } }] });
    const openai = { chat: { completions: { create } } } as unknown as OpenAI;

    const copy = await generatePublicCopy(openai, { ...input, condition_score: null, defects: [] }, "m");
    expect(copy.condition_note).toBeNull();
    expect((await generatePublicCopy(openai, input, "m")).condition_note).toBe("En muy buen estado.");
  });

  it("flags alarmist words", () => {
    const issues = auditCopy({ description: "Polo Nike.", condition_note: "Tiene un hueco en la manga." }, input);
    expect(issues).toContain("Usa palabras alarmistas");
  });

  it("flags overclaiming when there are defects", () => {
    const issues = auditCopy({ description: "Polo Nike.", condition_note: "Impecable, listo para usar ya mismo." }, input);
    expect(issues).toContain("Exagera el estado pese a tener defectos");
  });

  it("accepts a tactful disclosure", () => {
    const issues = auditCopy(
      { description: "Polo Nike de los Yankees.", condition_note: "Muy buen estado, con un detalle mínimo en una manga casi imperceptible." },
      input,
    );
    expect(issues).toEqual([]);
  });

  it("flags invented fit and misplaced 'precio especial'", () => {
    const issues = auditCopy(
      { description: "Polo Nike con corte regular.", condition_note: "Un detalle mínimo en la manga, por eso su precio especial." },
      { ...input, fit: null },
    );
    expect(issues).toEqual(["Menciona un corte que no está en los datos", "Dice 'precio especial' con buen estado"]);
  });
});
