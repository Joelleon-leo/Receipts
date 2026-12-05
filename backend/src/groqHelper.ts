import Groq from "groq-sdk";
import { getGroqConfig } from "./config.js";

/**
 * Invokes Groq chat completion across configured model candidates, falling back
 * cleanly if a model returns 404/decommissioned/unsupported for the active key.
 */
export async function invokeGroqWithFallback(params: {
  messages: Groq.Chat.Completions.ChatCompletionMessageParam[];
  tools?: Groq.Chat.Completions.ChatCompletionTool[];
  toolChoice?: Groq.Chat.Completions.ChatCompletionToolChoiceOption;
  temperature?: number;
}): Promise<{
  completion: Groq.Chat.Completions.ChatCompletion;
  modelUsed: string;
}> {
  const groqCfg = getGroqConfig();
  const groq = new Groq({ apiKey: groqCfg.apiKey });

  let lastModelError: unknown;
  for (const model of groqCfg.modelCandidates) {
    try {
      const completion = await groq.chat.completions.create({
        model,
        temperature: params.temperature ?? 0,
        messages: params.messages,
        ...(params.tools ? { tools: params.tools } : {}),
        ...(params.toolChoice ? { tool_choice: params.toolChoice } : {}),
      });
      return { completion, modelUsed: model };
    } catch (err) {
      lastModelError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isModelUnavailable =
        msg.includes("model_not_found") ||
        msg.includes("does not exist") ||
        msg.includes("decommissioned") ||
        msg.includes("tool") ||
        (typeof err === "object" &&
          err !== null &&
          "status" in err &&
          (err as { status?: number }).status === 404);
      if (!isModelUnavailable) {
        throw err;
      }
    }
  }

  throw lastModelError instanceof Error
    ? lastModelError
    : new Error("No configured Groq model succeeded.");
}
