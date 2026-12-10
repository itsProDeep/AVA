import { DurableObject } from "cloudflare:workers";
import { Lifecycle } from "agents/lifecycle";
import { WebSockets } from "agents/websockets";
import { streamChat, type LlmMessage } from "./llm.ts";
import { OPENING_INSTRUCTION, interviewerPrompt, isDifficulty, isTopic } from "./prompts.ts";
import type {
	AppEnv,
	ChatMessage,
	ClientMessage,
	Difficulty,
	Scorecard,
	ServerMessage,
	SessionSummary,
	Topic,
	WeakSpot,
} from "./types.ts";

/** Messages of the active session sent to the model (keeps us well inside the 24k context). */
const HISTORY_WINDOW = 30;
const MAX_USER_CHARS = 4000;

type Conn = { send(data: string): void };

type SessionRow = {
	id: string;
	topic: string;
	difficulty: string;
	status: string;
	started_at: number;
	ended_at: number | null;
	score: number | null;
	scorecard: string | null;
};

/**
 * One Durable Object per candidate (addressed by an id the browser keeps).
 *
 * - Agents SDK Lifecycle + WebSockets capability: hibernating WebSocket
 *   connections to the chat UI.
 * - Embedded SQLite: profile, interview sessions, full transcripts and the
 *   long-term "weak spots" memory that shapes future interviews.
 * - Kicks off the ScorecardWorkflow when a session ends, and receives the
 *   result back over RPC (saveScorecard).
 */
export class InterviewCoach extends DurableObject<AppEnv> {
	/** In-memory guard so two replies never stream at once for one candidate. */
	private busy = false;

	readonly webSockets: WebSockets = new WebSockets({
		handlers: {
			onConnect: (conn) => this.sendState(conn),
			onMessage: async (conn, raw) => {
				if (typeof raw !== "string") return;
				let msg: ClientMessage;
				try {
					msg = JSON.parse(raw) as ClientMessage;
				} catch {
					return this.send(conn, { type: "error", message: "Invalid message" });
				}
				try {
					await this.handle(conn, msg);
				} catch (err) {
					console.error("coach error", err);
					this.send(conn, { type: "error", message: "Something went wrong. Please try again." });
				}
			},
		},
	});

	readonly lifecycle = Lifecycle.install(this).use(this.webSockets);

	/** Runs once each time the object starts (also after hibernation). */
	onStart(): void {
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS sessions (
				id TEXT PRIMARY KEY,
				topic TEXT NOT NULL,
				difficulty TEXT NOT NULL,
				status TEXT NOT NULL,
				started_at INTEGER NOT NULL,
				ended_at INTEGER,
				score REAL,
				scorecard TEXT
			);
			CREATE TABLE IF NOT EXISTS messages (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				session_id TEXT NOT NULL,
				role TEXT NOT NULL,
				content TEXT NOT NULL,
				ts INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS messages_by_session ON messages (session_id, id);
			CREATE TABLE IF NOT EXISTS weak_spots (
				topic TEXT PRIMARY KEY,
				count INTEGER NOT NULL,
				last_seen INTEGER NOT NULL
			);
		`);
	}

	onRequest(): Response {
		return new Response("Connect with a WebSocket", { status: 426 });
	}

	// ---------------------------------------------------------------- protocol

	private async handle(conn: Conn, msg: ClientMessage): Promise<void> {
		switch (msg.type) {
			case "hello":
				return this.sendState(conn);
			case "set_name": {
				const name = String(msg.name ?? "").trim().slice(0, 40);
				this.ctx.storage.sql.exec(
					"INSERT INTO profile (key, value) VALUES ('name', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
					name,
				);
				return this.broadcastState();
			}
			case "start":
				if (!isTopic(msg.topic) || !isDifficulty(msg.difficulty)) {
					return this.send(conn, { type: "error", message: "Unknown topic or difficulty" });
				}
				return this.startSession(conn, msg.topic, msg.difficulty);
			case "chat":
				return this.chat(conn, String(msg.text ?? ""));
			case "end":
				return this.endSession(conn);
			case "forget_me":
				this.ctx.storage.sql.exec(
					"DELETE FROM messages; DELETE FROM sessions; DELETE FROM weak_spots; DELETE FROM profile;",
				);
				return this.broadcastState();
			default:
				return this.send(conn, { type: "error", message: "Unknown message type" });
		}
	}

	private async startSession(conn: Conn, topic: Topic, difficulty: Difficulty): Promise<void> {
		if (this.busy) return this.send(conn, { type: "error", message: "Ava is still replying." });
		// Starting over abandons an unfinished session instead of grading it.
		this.ctx.storage.sql.exec(
			"UPDATE sessions SET status = 'abandoned', ended_at = ? WHERE status = 'active'",
			Date.now(),
		);
		const id = crypto.randomUUID();
		this.ctx.storage.sql.exec(
			"INSERT INTO sessions (id, topic, difficulty, status, started_at) VALUES (?, ?, ?, 'active', ?)",
			id,
			topic,
			difficulty,
			Date.now(),
		);
		this.broadcastState();
		await this.reply(id, OPENING_INSTRUCTION);
	}

	private async chat(conn: Conn, text: string): Promise<void> {
		const session = this.activeSession();
		if (!session) return this.send(conn, { type: "error", message: "Start an interview first." });
		if (this.busy) return this.send(conn, { type: "error", message: "Ava is still replying." });
		const content = text.trim().slice(0, MAX_USER_CHARS);
		if (!content) return;

		const message = this.addMessage(session.id, "user", content);
		this.broadcast({ type: "user_message", message });
		await this.reply(session.id);
	}

	/** Streams the interviewer's next turn to every open tab, then stores it. */
	private async reply(sessionId: string, extraInstruction?: string): Promise<void> {
		const session = this.getSession(sessionId);
		if (!session) return;
		this.busy = true;
		try {
			const history = this.getMessages(sessionId).slice(-HISTORY_WINDOW);
			const system = interviewerPrompt({
				name: this.getName(),
				topic: session.topic,
				difficulty: session.difficulty,
				weakSpots: this.getWeakSpots().slice(0, 5),
				recent: this.listSessions().filter((s) => s.id !== sessionId).slice(0, 3),
			});
			const llmMessages: LlmMessage[] = [
				{ role: "system", content: system },
				...history.map((m) => ({ role: m.role, content: m.content })),
			];
			if (extraInstruction) llmMessages.push({ role: "user", content: extraInstruction });

			let full = "";
			for await (const delta of streamChat(this.env.AI, llmMessages)) {
				full += delta;
				this.broadcast({ type: "token", text: delta });
			}
			full = full.trim() || "Sorry, I lost my train of thought. Could you repeat that?";
			const message = this.addMessage(sessionId, "assistant", full);
			this.broadcast({ type: "reply_done", message });
		} finally {
			this.busy = false;
		}
	}

	private async endSession(conn: Conn): Promise<void> {
		const session = this.activeSession();
		if (!session) return this.send(conn, { type: "error", message: "No interview in progress." });
		const transcript = this.getMessages(session.id);
		if (!transcript.some((m) => m.role === "user")) {
			this.ctx.storage.sql.exec(
				"UPDATE sessions SET status = 'abandoned', ended_at = ? WHERE id = ?",
				Date.now(),
				session.id,
			);
			return this.broadcastState();
		}
		this.ctx.storage.sql.exec(
			"UPDATE sessions SET status = 'grading', ended_at = ? WHERE id = ?",
			Date.now(),
			session.id,
		);
		this.broadcastState();

		// Hand grading off to a durable Workflow: it retries the LLM call and
		// survives this object being evicted, then calls saveScorecard().
		await this.env.SCORECARD_WORKFLOW.create({
			id: session.id,
			params: {
				userId: this.lifecycle.name,
				sessionId: session.id,
				topic: session.topic,
				difficulty: session.difficulty,
				transcript,
			},
		});
	}

	// --------------------------------------------------------- RPC (Workflow)

	/** Called by ScorecardWorkflow when grading finishes (or fails). */
	async saveScorecard(sessionId: string, scorecard: Scorecard | null, error?: string): Promise<void> {
		await this.lifecycle.start();
		if (scorecard) {
			this.ctx.storage.sql.exec(
				"UPDATE sessions SET status = 'graded', score = ?, scorecard = ? WHERE id = ?",
				scorecard.score,
				JSON.stringify(scorecard),
				sessionId,
			);
			// Long-term memory: remember what the candidate struggled with.
			const now = Date.now();
			for (const topic of scorecard.weakTopics) {
				this.ctx.storage.sql.exec(
					`INSERT INTO weak_spots (topic, count, last_seen) VALUES (?, 1, ?)
					 ON CONFLICT(topic) DO UPDATE SET count = count + 1, last_seen = excluded.last_seen`,
					topic,
					now,
				);
			}
		} else {
			this.ctx.storage.sql.exec("UPDATE sessions SET status = 'failed' WHERE id = ?", sessionId);
		}
		this.broadcast({ type: "scorecard", sessionId, scorecard, error });
		this.broadcastState();
	}

	// ----------------------------------------------------------------- storage

	private getName(): string | null {
		const row = this.ctx.storage.sql
			.exec<{ value: string }>("SELECT value FROM profile WHERE key = 'name'")
			.toArray()[0];
		return row?.value || null;
	}

	private addMessage(sessionId: string, role: "user" | "assistant", content: string): ChatMessage {
		const ts = Date.now();
		this.ctx.storage.sql.exec(
			"INSERT INTO messages (session_id, role, content, ts) VALUES (?, ?, ?, ?)",
			sessionId,
			role,
			content,
			ts,
		);
		return { role, content, ts };
	}

	private getMessages(sessionId: string): ChatMessage[] {
		return this.ctx.storage.sql
			.exec<{ role: string; content: string; ts: number }>(
				"SELECT role, content, ts FROM messages WHERE session_id = ? ORDER BY id",
				sessionId,
			)
			.toArray()
			.map((r) => ({ role: r.role as ChatMessage["role"], content: r.content, ts: r.ts }));
	}

	private toSummary(r: SessionRow): SessionSummary {
		return {
			id: r.id,
			topic: r.topic as Topic,
			difficulty: r.difficulty as Difficulty,
			status: r.status as SessionSummary["status"],
			startedAt: r.started_at,
			endedAt: r.ended_at,
			score: r.score,
			scorecard: r.scorecard ? (JSON.parse(r.scorecard) as Scorecard) : null,
		};
	}

	private getSession(id: string): SessionSummary | null {
		const row = this.ctx.storage.sql.exec<SessionRow>("SELECT * FROM sessions WHERE id = ?", id).toArray()[0];
		return row ? this.toSummary(row) : null;
	}

	private activeSession(): SessionSummary | null {
		const row = this.ctx.storage.sql
			.exec<SessionRow>("SELECT * FROM sessions WHERE status = 'active' ORDER BY started_at DESC LIMIT 1")
			.toArray()[0];
		return row ? this.toSummary(row) : null;
	}

	private listSessions(): SessionSummary[] {
		return this.ctx.storage.sql
			.exec<SessionRow>(
				"SELECT * FROM sessions WHERE status != 'abandoned' ORDER BY started_at DESC LIMIT 20",
			)
			.toArray()
			.map((r) => this.toSummary(r));
	}

	private getWeakSpots(): WeakSpot[] {
		return this.ctx.storage.sql
			.exec<{ topic: string; count: number; last_seen: number }>(
				"SELECT topic, count, last_seen FROM weak_spots ORDER BY count DESC, last_seen DESC LIMIT 10",
			)
			.toArray()
			.map((r) => ({ topic: r.topic, count: r.count, lastSeen: r.last_seen }));
	}

	// ------------------------------------------------------------- messaging

	private snapshot(): ServerMessage {
		const active = this.activeSession();
		return {
			type: "state",
			name: this.getName(),
			active,
			messages: active ? this.getMessages(active.id) : [],
			sessions: this.listSessions(),
			weakSpots: this.getWeakSpots(),
		};
	}

	private send(conn: Conn, msg: ServerMessage): void {
		try {
			conn.send(JSON.stringify(msg));
		} catch {
			// Connection already closed.
		}
	}

	private sendState(conn: Conn): void {
		this.send(conn, this.snapshot());
	}

	private broadcast(msg: ServerMessage): void {
		const data = JSON.stringify(msg);
		for (const conn of this.webSockets.getConnections()) {
			try {
				conn.send(data);
			} catch {
				// Ignore closed connections.
			}
		}
	}

	private broadcastState(): void {
		this.broadcast(this.snapshot());
	}
}
