import type { InterviewCoach } from "./coach.ts";

/** Bindings declared in cloudflare.config.ts. */
export interface AppEnv {
	AI: Ai;
	SCORECARD_WORKFLOW: Workflow<ScorecardParams>;
}

/** Same-Worker exports, reachable through ctx.exports without extra bindings. */
export interface AppExports {
	InterviewCoach: DurableObjectNamespace<InterviewCoach>;
}

export type Topic = "dsa" | "system-design" | "lld" | "behavioral";
export type Difficulty = "junior" | "mid" | "senior";
export type Role = "user" | "assistant";

export interface ChatMessage {
	role: Role;
	content: string;
	ts: number;
}

export interface Scorecard {
	/** Overall score out of 10. */
	score: number;
	verdict: "strong hire" | "hire" | "lean hire" | "lean no hire" | "no hire";
	summary: string;
	strengths: string[];
	improvements: string[];
	/** Short topic labels the candidate struggled with, used as long-term memory. */
	weakTopics: string[];
	nextSteps: string[];
}

export interface SessionSummary {
	id: string;
	topic: Topic;
	difficulty: Difficulty;
	status: "active" | "grading" | "graded" | "failed" | "abandoned";
	startedAt: number;
	endedAt: number | null;
	score: number | null;
	scorecard: Scorecard | null;
}

export interface WeakSpot {
	topic: string;
	count: number;
	lastSeen: number;
}

export interface ScorecardParams {
	userId: string;
	sessionId: string;
	topic: Topic;
	difficulty: Difficulty;
	transcript: ChatMessage[];
}

/** Messages the browser sends over the WebSocket. */
export type ClientMessage =
	| { type: "hello" }
	| { type: "set_name"; name: string }
	| { type: "start"; topic: Topic; difficulty: Difficulty }
	| { type: "chat"; text: string }
	| { type: "end" }
	| { type: "forget_me" };

/** Messages the coach sends back. */
export type ServerMessage =
	| {
			type: "state";
			name: string | null;
			active: SessionSummary | null;
			messages: ChatMessage[];
			sessions: SessionSummary[];
			weakSpots: WeakSpot[];
	  }
	| { type: "token"; text: string }
	| { type: "reply_done"; message: ChatMessage }
	| { type: "user_message"; message: ChatMessage }
	| { type: "scorecard"; sessionId: string; scorecard: Scorecard | null; error?: string }
	| { type: "error"; message: string };
