import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { normalizeScorecard } from "../src/llm.ts";
import { interviewerPrompt } from "../src/prompts.ts";

describe("worker routes", () => {
	it("answers the health check", async () => {
		const response = await exports.default.fetch("https://example.com/api/health");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
	});

	it("rejects malformed candidate ids", async () => {
		const response = await exports.default.fetch("https://example.com/api/coach/bad!");
		expect(response.status).toBe(400);
	});
});

describe("normalizeScorecard", () => {
	it("clamps the score and fills a missing verdict", () => {
		const card = normalizeScorecard({
			score: 14,
			verdict: "maybe",
			summary: "ok",
			strengths: ["a", 3, ""],
			improvements: [],
			weakTopics: ["Graph Traversal"],
			nextSteps: [],
		});
		expect(card.score).toBe(10);
		expect(card.verdict).toBe("hire");
		expect(card.strengths).toEqual(["a"]);
		expect(card.weakTopics).toEqual(["graph traversal"]);
	});

	it("throws when there is no score", () => {
		expect(() => normalizeScorecard({ verdict: "hire" })).toThrow();
	});
});

describe("interviewerPrompt", () => {
	it("folds long-term memory into the system prompt", () => {
		const prompt = interviewerPrompt({
			name: "Vivek",
			topic: "system-design",
			difficulty: "mid",
			weakSpots: [{ topic: "cache invalidation", count: 2, lastSeen: 0 }],
			recent: [],
		});
		expect(prompt).toContain("cache invalidation (x2)");
		expect(prompt).toContain("Vivek");
	});
});
