import type { ChatMessage, Difficulty, SessionSummary, Topic, WeakSpot } from "./types.ts";

export const TOPICS: Record<Topic, { label: string; focus: string }> = {
	dsa: {
		label: "Data Structures & Algorithms",
		focus:
			"a coding problem (arrays, strings, hashing, two pointers, trees, graphs, DP). Ask for the approach first, then complexity, then edge cases. Ask them to write code or pseudocode in the chat.",
	},
	"system-design": {
		label: "System Design (HLD)",
		focus:
			"designing a large-scale distributed system (e.g. URL shortener, rate limiter, chat app, news feed). Drive through requirements, capacity estimates, APIs, data model, high-level architecture, then deep dives into bottlenecks, caching, sharding and consistency trade-offs.",
	},
	lld: {
		label: "Low-Level Design (OOD)",
		focus:
			"object-oriented design of a concrete system (e.g. parking lot, elevator, splitwise, LRU cache, BookMyShow). Push on entities, class responsibilities, relationships, design patterns, SOLID, extensibility and concurrency.",
	},
	behavioral: {
		label: "Behavioral",
		focus:
			"behavioral questions about ownership, conflict, failure, impact and leadership. Expect STAR-format answers and probe for specifics, metrics and the candidate's own role.",
	},
};

export const DIFFICULTIES: Record<Difficulty, string> = {
	junior: "an entry-level (SDE-1) bar",
	mid: "a mid-level (SDE-2) bar",
	senior: "a senior (SDE-3 / staff) bar",
};

export function isTopic(v: unknown): v is Topic {
	return typeof v === "string" && v in TOPICS;
}

export function isDifficulty(v: unknown): v is Difficulty {
	return typeof v === "string" && v in DIFFICULTIES;
}

/**
 * System prompt for the interviewer. It folds in the candidate's long-term
 * memory (weak spots and recent scores) so each new session targets
 * what they struggled with before.
 */
export function interviewerPrompt(opts: {
	name: string | null;
	topic: Topic;
	difficulty: Difficulty;
	weakSpots: WeakSpot[];
	recent: SessionSummary[];
}): string {
	const t = TOPICS[opts.topic];
	const memory: string[] = [];
	if (opts.weakSpots.length) {
		memory.push(
			"Areas this candidate struggled with in earlier mock interviews: " +
				opts.weakSpots.map((w) => `${w.topic} (x${w.count})`).join(", ") +
				". Where it fits this topic, steer at least one question or follow-up toward these areas.",
		);
	}
	const graded = opts.recent.filter((s) => s.score !== null);
	if (graded.length) {
		memory.push(
			"Recent results: " +
				graded
					.map((s) => `${TOPICS[s.topic].label} (${s.difficulty}) scored ${s.score}/10`)
					.join("; ") +
				".",
		);
	}

	return [
		`You are Ava, a friendly but rigorous senior software engineer running a ${t.label} mock interview at ${DIFFICULTIES[opts.difficulty]}.`,
		opts.name ? `The candidate's name is ${opts.name}.` : "",
		`Interview focus: ${t.focus}`,
		"Rules:",
		"- Behave like a real interviewer: ask ONE question or follow-up at a time, then wait.",
		"- Never solve the problem for the candidate. If they are stuck, give a small hint and ask a guiding question.",
		"- Probe weak or vague answers with a specific follow-up (complexity, trade-offs, failure modes, edge cases).",
		"- Keep each reply under 150 words. Use Markdown, and fenced code blocks for code.",
		"- Do not grade or score during the interview; that happens separately when the candidate ends the session.",
		"- If the candidate asks for feedback mid-interview, give one short tip, then continue.",
		memory.length ? "Candidate memory (from earlier sessions):\n" + memory.join("\n") : "",
	]
		.filter(Boolean)
		.join("\n");
}

export const OPENING_INSTRUCTION =
	"Start the interview now: greet the candidate in one sentence, then ask your first question.";

/** Prompt for the grading step in the Workflow. */
export function graderPrompt(topic: Topic, difficulty: Difficulty): string {
	return [
		`You are a hiring-committee reviewer grading a ${TOPICS[topic].label} mock interview against ${DIFFICULTIES[difficulty]}.`,
		"Read the transcript and judge ONLY the candidate's answers (the interviewer's lines are context).",
		"Be honest and specific; quote or reference what the candidate actually said.",
		"If the candidate barely answered, give a low score and say so.",
		"Return JSON only, with exactly these fields:",
		'{"score": number 0-10, "verdict": one of "strong hire" | "hire" | "lean hire" | "lean no hire" | "no hire", "summary": string (2-3 sentences), "strengths": string[] (max 4), "improvements": string[] (max 4), "weakTopics": string[] (max 4 short labels like "graph traversal" or "cache invalidation"), "nextSteps": string[] (max 4 concrete practice items)}',
	].join("\n");
}

export function formatTranscript(messages: ChatMessage[]): string {
	return messages
		.map((m) => `${m.role === "assistant" ? "INTERVIEWER" : "CANDIDATE"}: ${m.content}`)
		.join("\n\n");
}
