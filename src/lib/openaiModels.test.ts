import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatModel,
  chatSampling,
  isReasoningModel,
  languageHint,
  responseReasoning,
  transcribeModel,
  visionModel,
  webModel,
} from "./openaiModels";

afterEach(() => vi.unstubAllEnvs());

describe("OpenAI model defaults", () => {
  it("uses the current models when nothing is pinned", () => {
    for (const key of ["OPENAI_CHAT_MODEL", "OPENAI_VISION_MODEL", "OPENAI_WEB_MODEL", "OPENAI_TRANSCRIBE_MODEL"]) {
      vi.stubEnv(key, "");
    }
    expect([chatModel(), visionModel(), webModel()]).toEqual(["gpt-6-luna", "gpt-6-luna", "gpt-6-luna"]);
    expect(transcribeModel()).toBe("gpt-transcribe");
  });

  it("lets the web check follow the chat model unless it has its own", () => {
    vi.stubEnv("OPENAI_CHAT_MODEL", "chat-x");
    vi.stubEnv("OPENAI_WEB_MODEL", "");
    expect(webModel()).toBe("chat-x");
    vi.stubEnv("OPENAI_WEB_MODEL", "web-y");
    expect(webModel()).toBe("web-y");
  });
});

describe("params follow the model being called", () => {
  it("tells reasoning models apart from the older ones", () => {
    expect(["gpt-6-luna", "gpt-5.4-nano", "o4-mini"].every(isReasoningModel)).toBe(true);
    expect(["gpt-4o-mini", "gpt-4.1-mini", "gpt-transcribe"].some(isReasoningModel)).toBe(false);
  });

  it("sends an effort to reasoning models and a temperature to the rest", () => {
    expect(chatSampling("gpt-6-luna", 0, "low")).toEqual({ reasoning_effort: "low" });
    expect(chatSampling("gpt-4o-mini", 0, "low")).toEqual({ temperature: 0 });
    expect(responseReasoning("gpt-6-luna", "low")).toEqual({ reasoning: { effort: "low" } });
    expect(responseReasoning("gpt-4o-mini", "low")).toEqual({});
  });

  it("names the language field the way each transcription model expects", () => {
    expect(languageHint("gpt-transcribe", "es")).toEqual({ languages: ["es"] });
    expect(languageHint("gpt-4o-transcribe", "es")).toEqual({ language: "es" });
  });
});
