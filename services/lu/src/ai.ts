/**
 * The ai service, as Lu uses it: a person's settings for Lu, and one model step of a chat, its
 * answer read as it streams (JSON lines). Keys never leave `ai`.
 */
import type { AiCost, ChatEvent, ChatStepIn, LuSettings } from "@luminous-money/ai-api";
import type { Fetch } from "@luminous-money/tools";

export type StepResult =
  | {
      ok: true;
      message: { content: unknown[]; stop_reason: string | null; model: string };
      cost: AiCost;
    }
  | { ok: false; status: number; detail: string; code?: string; cost: AiCost | null };

export type AiPort = {
  settings(user: string): Promise<LuSettings | null>;
  step(
    user: string,
    input: ChatStepIn,
    onText: (text: string) => void,
    signal?: AbortSignal
  ): Promise<StepResult>;
};

export function aiPort(base: string, fetcher: Fetch = fetch): AiPort {
  const url = `${base}/api/ai/v1`;
  return {
    async settings(user) {
      try {
        const response = await fetcher(`${url}/me/lu`, { headers: { "x-user-id": user } });
        return response.ok ? ((await response.json()) as LuSettings) : null;
      } catch {
        return null;
      }
    },

    async step(user, input, onText, signal) {
      let response: Response;
      try {
        response = await fetcher(`${url}/me/chat`, {
          method: "POST",
          headers: { "x-user-id": user, "content-type": "application/json" },
          body: JSON.stringify(input),
          signal,
        });
      } catch {
        if (signal?.aborted) return { ok: false, status: 499, detail: "stopped", cost: null };
        return { ok: false, status: 503, detail: "the AI service couldn't be reached", cost: null };
      }
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => ({}))) as {
          detail?: string;
          code?: string;
        };
        return {
          ok: false,
          status: response.status,
          detail: body.detail ?? `the AI service said ${response.status}`,
          code: body.code,
          cost: null,
        };
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffered = "";
      let last: ChatEvent | null = null;
      const handle = (line: string) => {
        if (!line.trim()) return;
        const event = JSON.parse(line) as ChatEvent;
        if (event.type === "text") onText(event.text);
        else last = event;
      };
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffered += decoder.decode(value, { stream: true });
          let at: number;
          while ((at = buffered.indexOf("\n")) >= 0) {
            handle(buffered.slice(0, at));
            buffered = buffered.slice(at + 1);
          }
        }
        handle(buffered);
      } catch {
        if (signal?.aborted) return { ok: false, status: 499, detail: "stopped", cost: null };
        return { ok: false, status: 502, detail: "the model's answer was cut off", cost: null };
      }
      const end = last as ChatEvent | null;
      if (!end)
        return { ok: false, status: 502, detail: "the model's answer was cut off", cost: null };
      if (end.type === "done") return { ok: true, message: end.message, cost: end.cost };
      if (end.type === "error")
        return {
          ok: false,
          status: end.status,
          detail: end.detail,
          code: end.code,
          cost: end.cost,
        };
      return { ok: false, status: 502, detail: "the model's answer was cut off", cost: null };
    },
  };
}
