// Ava: AI mock interview coach. Vanilla JS client.
// Talks to the candidate's Durable Object over one WebSocket: /api/coach/:candidateId

const TOPIC_LABELS = {
	dsa: "DSA",
	"system-design": "System Design",
	lld: "Low-Level Design",
	behavioral: "Behavioral",
};
const LEVEL_LABELS = { junior: "SDE-1", mid: "SDE-2", senior: "Senior" };

const $ = (id) => document.getElementById(id);
const els = {
	name: $("name"),
	topic: $("topic"),
	difficulty: $("difficulty"),
	start: $("start"),
	weakSpots: $("weak-spots"),
	sessions: $("sessions"),
	conn: $("conn"),
	forget: $("forget"),
	statusBar: $("status-bar"),
	messages: $("messages"),
	composer: $("composer"),
	input: $("input"),
	send: $("send"),
	end: $("end"),
	mic: $("mic"),
	dialog: $("scorecard-dialog"),
	scorecard: $("scorecard"),
};

// --- identity: a random id kept in this browser is the candidate's "account"
function candidateId() {
	let id = localStorage.getItem("ava.candidateId");
	if (!id) {
		id = crypto.randomUUID().replaceAll("-", "");
		localStorage.setItem("ava.candidateId", id);
	}
	return id;
}

// --- state
let ws;
let retry = 0;
let state = { name: null, active: null, messages: [], sessions: [], weakSpots: [] };
let streaming = null; // { el, text }
let pendingGrade = null; // sessionId we are waiting on

// --- websocket
function connect() {
	const proto = location.protocol === "https:" ? "wss" : "ws";
	ws = new WebSocket(`${proto}://${location.host}/api/coach/${candidateId()}`);
	ws.addEventListener("open", () => {
		retry = 0;
		setConn(true);
	});
	ws.addEventListener("close", () => {
		setConn(false);
		streaming = null;
		setTimeout(connect, Math.min(10000, 500 * 2 ** retry++));
	});
	ws.addEventListener("message", (e) => {
		let msg;
		try {
			msg = JSON.parse(e.data);
		} catch {
			return;
		}
		onServerMessage(msg);
	});
}

function send(msg) {
	if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
	else showStatus("Reconnecting… try again in a moment.");
}

function setConn(online) {
	els.conn.textContent = online ? "Connected" : "Reconnecting…";
	els.conn.classList.toggle("online", online);
}

function onServerMessage(msg) {
	switch (msg.type) {
		case "state":
			state = msg;
			renderAll();
			break;
		case "user_message":
			state.messages.push(msg.message);
			appendMessage(msg.message);
			break;
		case "token":
			if (!streaming) {
				streaming = { text: "", el: appendMessage({ role: "assistant", content: "" }) };
				streaming.el.querySelector(".body").classList.add("typing");
			}
			streaming.text += msg.text;
			streaming.el.querySelector(".body").innerHTML = renderMarkdown(streaming.text);
			scrollToBottom();
			updateControls();
			break;
		case "reply_done":
			state.messages.push(msg.message);
			if (streaming) {
				const body = streaming.el.querySelector(".body");
				body.classList.remove("typing");
				body.innerHTML = renderMarkdown(msg.message.content);
			} else {
				appendMessage(msg.message);
			}
			streaming = null;
			updateControls();
			els.input.focus();
			break;
		case "scorecard":
			if (msg.scorecard) {
				const session = state.sessions.find((s) => s.id === msg.sessionId);
				openScorecard({ ...(session ?? {}), scorecard: msg.scorecard });
			} else {
				showStatus(msg.error ?? "Grading failed.");
			}
			pendingGrade = null;
			break;
		case "error":
			showStatus(msg.message);
			break;
		default:
			// Agents SDK protocol frames (identity, etc.) are not used by this client.
			break;
	}
}

// --- rendering
function renderAll() {
	if (document.activeElement !== els.name) els.name.value = state.name ?? "";
	renderMessages();
	renderWeakSpots();
	renderSessions();
	updateControls();
	const grading = state.sessions.find((s) => s.status === "grading");
	if (grading) showStatus("⏳ Workflow is grading your last interview with Llama 3.3…", true);
	else if (!pendingGrade) hideStatus();
}

function renderMessages() {
	els.messages.innerHTML = "";
	if (!state.active) {
		els.messages.append(welcomeEl);
		return;
	}
	const header = document.createElement("div");
	header.className = "muted";
	header.style.textAlign = "center";
	header.style.fontSize = "13px";
	header.textContent = `${TOPIC_LABELS[state.active.topic]} · ${LEVEL_LABELS[state.active.difficulty]} · started ${new Date(state.active.startedAt).toLocaleTimeString()}`;
	els.messages.append(header);
	for (const m of state.messages) appendMessage(m, false);
	if (streaming) {
		els.messages.append(streaming.el);
	}
	scrollToBottom();
}

function appendMessage(m, scroll = true) {
	const el = document.createElement("div");
	el.className = `msg ${m.role}`;
	el.innerHTML = `<div class="who">${m.role === "assistant" ? "Ava · interviewer" : "You"}</div><div class="body"></div>`;
	el.querySelector(".body").innerHTML = renderMarkdown(m.content);
	welcomeEl.remove();
	els.messages.append(el);
	if (scroll) scrollToBottom();
	return el;
}

function renderWeakSpots() {
	els.weakSpots.innerHTML = "";
	if (!state.weakSpots.length) {
		els.weakSpots.innerHTML = '<li class="empty">None yet. Finish an interview to build your profile.</li>';
		return;
	}
	for (const w of state.weakSpots) {
		const li = document.createElement("li");
		li.textContent = w.count > 1 ? `${w.topic} ×${w.count}` : w.topic;
		els.weakSpots.append(li);
	}
}

function renderSessions() {
	els.sessions.innerHTML = "";
	const past = state.sessions.filter((s) => s.status !== "active");
	if (!past.length) {
		els.sessions.innerHTML = '<li class="empty">No interviews yet.</li>';
		return;
	}
	for (const s of past) {
		const li = document.createElement("li");
		const btn = document.createElement("button");
		const when = new Date(s.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
		let right = "";
		if (s.status === "graded") right = `<span class="score ${scoreClass(s.score)}">${s.score}/10</span>`;
		else if (s.status === "grading") right = '<span class="muted">grading…</span>';
		else if (s.status === "failed") right = '<span class="muted">failed</span>';
		btn.innerHTML = `<span>${escapeHtml(TOPIC_LABELS[s.topic])}<span class="meta">${LEVEL_LABELS[s.difficulty]} · ${when}</span></span>${right}`;
		btn.disabled = s.status !== "graded";
		btn.addEventListener("click", () => openScorecard(s));
		li.append(btn);
		els.sessions.append(li);
	}
}

function updateControls() {
	const active = Boolean(state.active);
	const busy = Boolean(streaming);
	els.input.disabled = !active;
	els.send.disabled = !active || busy;
	els.end.disabled = !active || busy;
	els.mic.disabled = !active;
	els.start.textContent = active ? "Restart with new settings" : "Start interview";
	els.input.placeholder = active ? "Type your answer… (Enter to send, Shift+Enter for a new line)" : "Start an interview to begin…";
}

function scoreClass(score) {
	return score >= 7 ? "good" : score >= 5 ? "mid" : "bad";
}

function openScorecard(session) {
	const c = session.scorecard;
	if (!c) return;
	const list = (title, items) =>
		items?.length ? `<div class="card-section"><h3>${title}</h3><ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul></div>` : "";
	els.scorecard.innerHTML = `
		<div class="card-head">
			<div class="big-score score ${scoreClass(c.score)}">${c.score}<span class="muted" style="font-size:20px">/10</span></div>
			<div>
				<div class="muted" style="font-size:13px">${escapeHtml(TOPIC_LABELS[session.topic] ?? "Interview")} · ${LEVEL_LABELS[session.difficulty] ?? ""}</div>
				<span class="verdict">${escapeHtml(c.verdict)}</span>
			</div>
		</div>
		<p style="line-height:1.6">${escapeHtml(c.summary)}</p>
		${list("Strengths", c.strengths)}
		${list("To improve", c.improvements)}
		${list("Practice next", c.nextSteps)}
		${list("Added to your weak spots", c.weakTopics)}
	`;
	if (!els.dialog.open) els.dialog.showModal();
}

function showStatus(text, sticky = false) {
	els.statusBar.textContent = text;
	els.statusBar.classList.remove("hidden");
	clearTimeout(showStatus.t);
	if (!sticky) showStatus.t = setTimeout(hideStatus, 5000);
}
function hideStatus() {
	els.statusBar.classList.add("hidden");
}

function scrollToBottom() {
	els.messages.scrollTop = els.messages.scrollHeight;
}

// --- tiny, safe Markdown: escape first, then format code fences, inline code, bold, lists
function escapeHtml(s) {
	return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function renderMarkdown(src) {
	const parts = escapeHtml(src).split(/```/);
	return parts
		.map((part, i) => {
			if (i % 2 === 1) {
				const code = part.replace(/^[\w+-]*\n/, "");
				return `<pre><code>${code}</code></pre>`;
			}
			return part
				.split(/\n{2,}/)
				.map((block) => {
					const lines = block.split("\n");
					if (lines.every((l) => /^\s*([-*]|\d+\.)\s+/.test(l) || !l.trim())) {
						return `<ul>${lines.filter((l) => l.trim()).map((l) => `<li>${inline(l.replace(/^\s*([-*]|\d+\.)\s+/, ""))}</li>`).join("")}</ul>`;
					}
					return block.trim() ? `<p>${inline(block).replace(/\n/g, "<br>")}</p>` : "";
				})
				.join("");
		})
		.join("");
}

function inline(s) {
	return s
		.replace(/`([^`]+)`/g, "<code>$1</code>")
		.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
		.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
}

// --- voice input (Web Speech API, where the browser supports it)
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
if (Recognition) {
	els.mic.hidden = false;
	els.mic.addEventListener("click", () => {
		if (recognition) {
			recognition.stop();
			return;
		}
		recognition = new Recognition();
		recognition.lang = navigator.language || "en-US";
		recognition.interimResults = true;
		recognition.continuous = true;
		const base = els.input.value ? els.input.value.trimEnd() + " " : "";
		recognition.onresult = (e) => {
			let text = "";
			for (const r of e.results) text += r[0].transcript;
			els.input.value = base + text;
			autosize();
		};
		recognition.onend = () => {
			recognition = null;
			els.mic.classList.remove("listening");
		};
		recognition.onerror = (e) => showStatus(`Voice input error: ${e.error}`);
		recognition.start();
		els.mic.classList.add("listening");
	});
}

// --- events
const welcomeEl = $("welcome");

els.start.addEventListener("click", () => {
	if (state.active && state.messages.some((m) => m.role === "user") && !confirm("Abandon the current interview and start a new one?")) return;
	send({ type: "start", topic: els.topic.value, difficulty: els.difficulty.value });
});

els.composer.addEventListener("submit", (e) => {
	e.preventDefault();
	const text = els.input.value.trim();
	if (!text || els.send.disabled) return;
	recognition?.stop();
	send({ type: "chat", text });
	els.input.value = "";
	autosize();
});

els.input.addEventListener("keydown", (e) => {
	if (e.key === "Enter" && !e.shiftKey) {
		e.preventDefault();
		els.composer.requestSubmit();
	}
});
els.input.addEventListener("input", autosize);
function autosize() {
	els.input.style.height = "auto";
	els.input.style.height = Math.min(200, els.input.scrollHeight) + "px";
}

els.end.addEventListener("click", () => {
	if (!state.active) return;
	pendingGrade = state.active.id;
	send({ type: "end" });
});

els.name.addEventListener("change", () => send({ type: "set_name", name: els.name.value }));

els.forget.addEventListener("click", () => {
	if (confirm("Delete all your interviews, transcripts and weak spots?")) send({ type: "forget_me" });
});

connect();
