import type { AppEnv, AppExports } from "./types.ts";

export { InterviewCoach } from "./coach.ts";
export { ScorecardWorkflow } from "./scorecard-workflow.ts";

/** Candidate ids are random, generated in the browser and kept in localStorage. */
const CANDIDATE_ID = /^[A-Za-z0-9_-]{16,64}$/;

export default {
	async fetch(request: Request, _env: AppEnv, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);

		// WebSocket endpoint: /api/coach/:candidateId -> that candidate's Durable Object.
		const match = url.pathname.match(/^\/api\/coach\/([^/]+)$/);
		if (match) {
			const id = decodeURIComponent(match[1]);
			if (!CANDIDATE_ID.test(id)) return new Response("Bad candidate id", { status: 400 });
			const coaches = (ctx.exports as unknown as AppExports).InterviewCoach;
			return coaches.getByName(id).fetch(request);
		}

		if (url.pathname === "/api/health") {
			return Response.json({ ok: true });
		}

		// Everything else is served from public/ as static assets.
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<AppEnv>;
