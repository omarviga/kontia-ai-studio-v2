import { GoogleGenAI } from "@google/genai";

export function getGeminiApiKey(): string {
  return (process.env["GEMINI_API_KEY"] ?? "").trim();
}

export function createGeminiClient(): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY no está configurada en el servidor. Agrégala en Settings > Secrets.",
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}
