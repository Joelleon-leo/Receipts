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
  const groq = new Groq({
    apiKey: groqCfg.apiKey,
    timeout: 25_000,
    maxRetries: 3,
  });

  let lastModelError: unknown;
  for (const model of groqCfg.modelCandidates) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
        }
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
        const lower = msg.toLowerCase();
        const status =
          typeof err === "object" && err !== null && "status" in err
            ? (err as { status?: number }).status
            : undefined;

        const isTransientNet =
          lower.includes("connection error") ||
          lower.includes("fetch failed") ||
          lower.includes("econnreset") ||
          lower.includes("etimedout") ||
          lower.includes("timeout") ||
          status === 429 ||
          (status !== undefined && status >= 500);

        if (isTransientNet && attempt < 2) {
          continue;
        }

        const isModelUnavailable =
          msg.includes("model_not_found") ||
          msg.includes("does not exist") ||
          msg.includes("decommissioned") ||
          msg.includes("tool") ||
          status === 404;

        if (isModelUnavailable || isTransientNet) {
          break;
        }
        throw err;
      }
    }
  }

  throw lastModelError instanceof Error
    ? lastModelError
    : new Error("No configured Groq model succeeded.");
}
