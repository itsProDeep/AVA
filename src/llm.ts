import type { Scorecard } from "./types.ts";

/** Llama 3.3 70B on Workers AI (fp8, speed-optimized). 24k token context. */
export const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

export interface LlmMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

// Workers AI's typed model map changes often; keep the call site loosely typed.
type LooseAi = { run(model: string, input: Record<string, unknown>): Promise<unknown> };

/**
 * Streams a chat completion from Workers AI and yields text deltas.
 * Workers AI returns server-sent events: `data: {"response":"..."}` lines,
 * ending with `data: [DONE]`. OpenAI-style `choices[0].delta.content`
 * chunks are handled too.
 */
export async function* streamChat(
	ai: Ai,
	messages: LlmMessage[],
	opts: { maxTokens?: number; temperature?: number } = {},
): AsyncGenerator<string> {
	const stream = (await (ai as unknown as LooseAi).run(MODEL, {
		messages,
		stream: true,
		max_tokens: opts.maxTokens ?? 600,
		temperature: opts.temperature ?? 0.6,
	})) as ReadableStream<Uint8Array>;

	const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += value;
		const lines = buffer.split("\n");
		buffer = lines.pop() ?? "";
		for (const line of lines) {
			const trimmed = line.trim();
			if (!trimmed.startsWith("data:")) continue;
			const data = trimmed.slice(5).trim();
			if (data === "[DONE]") return;
			try {
				const json = JSON.parse(data) as {
					response?: string;
					choices?: { delta?: { content?: string } }[];
				};
				const text = json.response ?? json.choices?.[0]?.delta?.content ?? "";
				if (text) yield text;
			} catch {
				// Partial or non-JSON keep-alive line: ignore.
			}
		}
	}
}

const SCORECARD_SCHEMA = {
	type: "object",
	properties: {
		score: { type: "number" },
		verdict: { type: "string" },
		summary: { type: "string" },
		strengths: { type: "array", items: { type: "string" } },
		improvements: { type: "array", items: { type: "string" } },
		weakTopics: { type: "array", items: { type: "string" } },
		nextSteps: { type: "array", items: { type: "string" } },
	},
	required: ["score", "verdict", "summary", "strengths", "improvements", "weakTopics", "nextSteps"],
};

/** Asks Llama 3.3 for a structured scorecard (JSON mode) and validates it. */
export async function gradeTranscript(ai: Ai, system: string, transcript: string): Promise<Scorecard> {
	const result = (await (ai as unknown as LooseAi).run(MODEL, {
		messages: [
			{ role: "system", content: system },
			{ role: "user", content: `Transcript:\n\n${transcript}` },
		],
		response_format: { type: "json_schema", json_schema: SCORECARD_SCHEMA },
		max_tokens: 1200,
		temperature: 0.2,
	})) as { response?: unknown; choices?: { message?: { content?: string } }[] };

	const raw = result.response ?? result.choices?.[0]?.message?.content;
	return normalizeScorecard(typeof raw === "string" ? parseJsonLoose(raw) : raw);
}

function parseJsonLoose(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		const match = text.match(/\{[\s\S]*\}/);
		if (!match) throw new Error("Model did not return JSON");
		return JSON.parse(match[0]);
	}
}

const VERDICTS: Scorecard["verdict"][] = ["strong hire", "hire", "lean hire", "lean no hire", "no hire"];

function strings(v: unknown, max = 4): string[] {
	return Array.isArray(v)
		? v
				.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
				.map((x) => x.trim().slice(0, 300))
				.slice(0, max)
		: [];
}

/** Never trust model output blindly: clamp, default and trim every field. */
export function normalizeScorecard(input: unknown): Scorecard {
	if (!input || typeof input !== "object") throw new Error("Scorecard is not an object");
	const o = input as Record<string, unknown>;
	const score = Math.max(0, Math.min(10, Math.round(Number(o.score) * 10) / 10));
	if (!Number.isFinite(score)) throw new Error("Scorecard has no numeric score");
	const verdict = String(o.verdict ?? "").toLowerCase() as Scorecard["verdict"];
	return {
		score,
		verdict: VERDICTS.includes(verdict) ? verdict : score >= 7 ? "hire" : score >= 5 ? "lean no hire" : "no hire",
		summary: String(o.summary ?? "").slice(0, 1000),
		strengths: strings(o.strengths),
		improvements: strings(o.improvements),
		weakTopics: strings(o.weakTopics).map((t) => t.toLowerCase().slice(0, 60)),
		nextSteps: strings(o.nextSteps),
	};
}
