import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { gradeTranscript } from "./llm.ts";
import { formatTranscript, graderPrompt } from "./prompts.ts";
import type { AppEnv, AppExports, Scorecard, ScorecardParams } from "./types.ts";

/**
 * Durable, multi-step grading pipeline that runs after an interview ends.
 *
 * 1. grade:   ask Llama 3.3 (JSON mode) for a structured scorecard. Retries
 *             with exponential backoff if the model call fails or returns
 *             unusable JSON.
 * 2. save:    hand the scorecard back to the candidate's Durable Object over
 *             RPC, which updates long-term memory and pushes it to the UI.
 *
 * Each step's result is persisted by Workflows, so a retry or a restart
 * never re-runs a step that already succeeded.
 */
export class ScorecardWorkflow extends WorkflowEntrypoint<AppEnv, ScorecardParams> {
	async run(event: WorkflowEvent<ScorecardParams>, step: WorkflowStep): Promise<Scorecard | null> {
		const { userId, sessionId, topic, difficulty, transcript } = event.payload;

		let scorecard: Scorecard | null = null;
		let error: string | undefined;
		try {
			scorecard = await step.do(
				"grade transcript with Llama 3.3",
				{ retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "2 minutes" },
				async () => gradeTranscript(this.env.AI, graderPrompt(topic, difficulty), formatTranscript(transcript)),
			);
		} catch (err) {
			error = "Grading failed after several attempts. Please try another session.";
			console.error("grading failed", sessionId, err);
		}

		await step.do(
			"save scorecard to coach memory",
			{ retries: { limit: 5, delay: "2 seconds", backoff: "exponential" } },
			async () => {
				const coaches = (this.ctx.exports as unknown as AppExports).InterviewCoach;
				await coaches.getByName(userId).saveScorecard(sessionId, scorecard, error);
			},
		);

		return scorecard;
	}
}
