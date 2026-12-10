# Ava: AI mock interview coach on Cloudflare

**Live demo:** https://rapid-king-26bf.pradeepkumarsingh564.workers.dev

Ava is an AI interviewer for software engineering interviews. Pick an interview type (DSA, System Design, Low-Level Design or Behavioral) and a level, and Ava runs a realistic mock interview: one question at a time, follow-ups on vague answers, hints instead of solutions. Answer by typing or by voice.

When you end the interview, a durable **Cloudflare Workflow** grades the transcript with **Llama 3.3** and produces a scorecard (score, verdict, strengths, improvements, practice plan). The weak topics it finds are stored in your **Durable Object's memory**, and the next interview is steered toward them.

## How it maps to the assignment

| Requirement | Implementation |
| --- | --- |
| **LLM** | Llama 3.3 70B (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) on **Workers AI**, streamed token by token for the interviewer, and in JSON mode for grading ([`src/llm.ts`](src/llm.ts)). |
| **Workflow / coordination** | **Agents SDK** Lifecycle + `WebSockets` capability on a **Durable Object** coordinates the live chat ([`src/coach.ts`](src/coach.ts)). A **Cloudflare Workflow** runs the multi-step grading pipeline with retries and exponential backoff, then calls back into the Durable Object over RPC ([`src/scorecard-workflow.ts`](src/scorecard-workflow.ts)). |
| **User input (chat or voice)** | Chat UI served as static assets from the same Worker ([`public/`](public/)), connected over a WebSocket. Voice input via the browser's Web Speech API (🎤 button, Chrome/Edge/Safari). |
| **Memory / state** | Each candidate has their own SQLite-backed Durable Object storing profile, sessions, full transcripts, scorecards and a ranked list of **weak spots**. That memory is folded into the interviewer's system prompt for every new session ([`src/prompts.ts`](src/prompts.ts)). |

## Architecture

```
Browser (public/index.html + app.js)
   │  WebSocket  /api/coach/:candidateId   (id kept in localStorage)
   ▼
Worker (src/index.ts) ── ctx.exports.InterviewCoach.getByName(id)
   ▼
InterviewCoach Durable Object (src/coach.ts)
   • Agents SDK Lifecycle + WebSockets (hibernating connections, multi-tab broadcast)
   • SQLite: profile, sessions, messages, weak_spots
   • chat → Workers AI Llama 3.3 (streaming) → tokens pushed to every open tab
   • end  → SCORECARD_WORKFLOW.create({ transcript, ... })
                     ▼
        ScorecardWorkflow (src/scorecard-workflow.ts)
          step 1  grade transcript with Llama 3.3 (JSON schema, 3 retries, backoff)
          step 2  RPC InterviewCoach.saveScorecard()  → update memory, push scorecard to UI
```

Design notes:

- **One Durable Object per candidate.** It is the single writer for that candidate's state, so there are no races between tabs, and it holds the WebSocket connections, which hibernate while idle.
- **Grading is a Workflow, not inline.** Grading is slower and can fail (model timeouts, malformed JSON). As a Workflow it is retried with backoff, survives the Durable Object being evicted, and each finished step is persisted, so a retry never re-runs a step that already succeeded.
- **LLM output is never trusted.** The scorecard is requested with a JSON schema, then parsed defensively, clamped and trimmed (`normalizeScorecard`).
- **Bounded context.** Only the last 30 messages of a session go to the model, keeping requests well inside Llama 3.3's 24k-token window.
- **No accounts.** The browser generates a random candidate id. "Forget me" deletes everything stored for it.

## Project layout

```
cloudflare.config.ts        Worker, bindings (AI, Workflow) and exports (Durable Object, Workflow)
src/index.ts                Worker entry: routes /api/coach/:id to the candidate's Durable Object
src/coach.ts                InterviewCoach Durable Object (Agents SDK Lifecycle + WebSockets, SQLite memory)
src/scorecard-workflow.ts   ScorecardWorkflow: grade, then save back to the Durable Object
src/llm.ts                  Workers AI helpers: streaming parser, JSON grading, validation
src/prompts.ts              Interviewer and grader prompts, topic definitions
public/                     Chat UI (vanilla HTML/CSS/JS, voice input)
test/index.test.ts          Vitest tests (routing, scorecard validation, memory in prompt)
PROMPTS.md                  AI prompts used to build this project
```

## Run it

Requirements: Node.js 22.23+ (or 24.22+), a Cloudflare account, and the Cloudflare CLI:

```bash
npm install --global cf
cf auth login
```

Install dependencies:

```bash
npm install
```

### Local development

```bash
npm run dev
```

Open the URL it prints. The Workers AI binding always runs remotely, so you must be signed in. Local development runs the Workers runtime (workerd), which needs macOS 13.5+ or Linux with glibc 2.35+.

### Tests

```bash
npm test
```

### Deploy

```bash
npm run deploy
```

`cf deploy` builds the project, creates the Durable Object class and the `interview-scorecard` Workflow, and prints the `*.workers.dev` URL.

If your machine cannot run workerd (for example macOS older than 13.5), the build step fails while generating runtime types. Build without them and deploy the prebuilt output instead: temporarily change `cloudflare()` in `vite.config.ts` to `cloudflare({ types: { includeRuntime: false } })`, then run:

```bash
cf build && cf deploy --prebuilt
```

## Using it

1. Optionally enter your name, choose an interview type and level, and press **Start interview**.
2. Answer Ava's questions by typing (Enter to send, Shift+Enter for a new line) or with the 🎤 button.
3. Press **End & get scorecard**. The status bar shows the Workflow grading; the scorecard opens when it finishes.
4. Past interviews and your weak spots appear in the sidebar. Start another interview and Ava will probe those weak spots.

Open the app in two tabs to see both update live: they share the same Durable Object.
