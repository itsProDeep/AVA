import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const WORKER_NAME = "rapid-king-26bf";

export default defineConfig({
	worker: {
		name: WORKER_NAME,
		compatibilityDate: "2026-12-07",
		// The Agents SDK needs Node.js compatibility.
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		env: {
			// Workers AI: Llama 3.3 runs through this binding, no API key needed.
			// Workers AI has no local simulation, so `cf dev` calls the real service.
			AI: bindings.ai({ dev: { remote: true } }),
			// Durable Workflow that grades a finished interview and writes the scorecard.
			SCORECARD_WORKFLOW: bindings.workflow({
				name: "interview-scorecard",
				worker: WORKER_NAME,
				exportName: "ScorecardWorkflow",
			}),
		},
		exports: {
			// One SQLite-backed Durable Object per candidate: chat state + long-term memory.
			InterviewCoach: exports.durableObject({ storage: "sqlite" }),
			ScorecardWorkflow: exports.workflow({ name: "interview-scorecard" }),
		},
		assets: {
			// The chat UI is static (public/). Only /api/* reaches the Worker first.
			runWorkerFirst: ["/api/*"],
		},
	},
});
