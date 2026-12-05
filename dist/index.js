// =====================================================================
// Project Positronic — Polytemporal Cognitive Engram Memory Substrate
// Copyright (C) 2026 Shing Wong. All Rights Reserved.
// =====================================================================
// This program is DUAL-LICENSED. You may redistribute and/or modify it 
// under the terms of the GNU Affero General Public License as published by the 
// Free Software Foundation, either version 3 of the License, or (at your 
// option) any later version.
//
// Alternatively, commercial entities, multi-tenant instances, and Managed 
// Service Providers (MSPs) may utilize this program under a separate, 
// proprietary Commercial License Waiver issued directly by the copyright 
// holder, completely exempt from the network-use copyleft restrictions of 
// the AGPLv3 Section 13.
//
// This program is distributed in the hope that it will be useful, but 
// WITHOUT ANY WARRANTY; without even the implied warranty of 
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU 
// Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License 
// along with this program. If not, see <https://gnu.org>.
// =====================================================================
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
// Every verb is delegated to the positronic_ai Python package (PAI, Task 8).
// No python import in TS — always spawnSync `paiPython() -m positronic_ai <verb>`.
// Explicit env override first (POSITRONIC_PYTHON / PAI_PYTHON), then PATH python3.
export function paiPython() {
    const env = (typeof process !== "undefined" && process.env && (process.env.POSITRONIC_PYTHON || process.env.PAI_PYTHON)) || "";
    if (env) {
        try {
            fs.accessSync(env, fs.constants.X_OK);
            return env;
        }
        catch { }
    }
    return "python3";
}
// Fix 7 — project root fallback: this file lives at
// <project>/.opencode/plugins/positronic.js. v2 tool contexts and session
// events don't reliably carry the session directory, and process.cwd() is
// the serve daemon's cwd — not the project. Derive it from our own location
// (each project loads its own copy => correct by construction).
export function projectDir() {
    // Deploy assumption: this file is <project>/.opencode/plugins/positronic.js
    // (3x dirname). Under vitest/dev (src/index.ts, dist/index.js) this resolves
    // to the repo umbrella instead — harmless: toolDir prefers args.dir and
    // ctx.directory first, and tests always pass explicit dirs.
    //
    // Fix 10 follow-up (global install): for a GLOBAL install the derived dir
    // (~/.local/share/positronic) is wrong-but-existent, and it SHADOWS the
    // correct process.cwd() when the serve daemon runs inside the project.
    // Only claim the dir when it quacks like a project (has .positronic/).
    try {
        const d = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
        let has = false;
        try {
            has = fs.statSync(path.join(d, ".positronic")).isDirectory();
        }
        catch {
            has = false;
        }
        if (!has) {
            // Fix 11 — make the rejection visible (silent undefined hid the bug).
            logIngest(`projectDir: rejected candidate ${d} (no .positronic/)`);
            return undefined;
        }
        return d;
    }
    catch {
        return undefined;
    }
}
// Fix 10 — global-install safety. projectDir() (file-location, patch-2 Fix 7)
// only holds for <project>/.opencode/plugins/positronic.js copies. opencode's
// PluginInput carries the real project dir; prefer it, keep projectDir() as a
// last-resort fallback for older hosts.
let __posProjectRoot;
// Live finding (serve): ctx.worktree can be an OBJECT, not a string —
// blindly preferring it yields "v2 project root=[object Object]". Accept
// only non-empty strings; unwrap common object shapes.
export function asDir(v) {
    if (typeof v === "string" && v)
        return v;
    if (v && typeof v === "object") {
        for (const k of ["path", "directory", "root", "cwd"]) {
            if (typeof v[k] === "string" && v[k])
                return v[k];
        }
    }
    return undefined;
}
export function setProjectRoot(dir, opts) {
    const d = asDir(dir);
    if (!d)
        return;
    // Root guard — a multi-project service calls setup() once per project and
    // the last write won: the serve daemon's home dir (no .positronic/) claimed
    // the root and every brain tool fell back to PAI defaults, looking for
    // ~/.positronic/brains/kairos/memory.db. Same rule as projectDir(): only
    // claim a dir that quacks like a project. Env/config roots re-read in
    // projectRoot() are unaffected by this guard.
    //
    // `trusted` is for roots the host asserts are the session's project —
    // $POSITRONIC_PROJECT_DIR, or ctx.location/ctx.project, which opencode fills
    // with the real project directory. A brand-new project has no .positronic/
    // until the first `positronic init`, and rejecting it there is how a fresh
    // project keeps whatever root claimed first: tools and live ingestion then
    // land in another project's brain (seen live: a new project's session
    // ingested into the previous project's root, skipped as live=false).
    // Weaker sources (ctx.directory / ctx.worktree — the daemon cwd in that same
    // bug) keep the .positronic/ requirement.
    let has = false;
    try {
        has = fs.statSync(path.join(d, ".positronic")).isDirectory();
    }
    catch {
        has = false;
    }
    if (has || opts?.trusted) {
        if (!has)
            logIngest(`setProjectRoot: claiming fresh project ${d} (trusted, no .positronic/ yet)`);
        __posProjectRoot = d;
    }
    else {
        logIngest(`setProjectRoot: rejected ${d} (no .positronic/)`);
    }
}
export function v2ResetProjectRoot() { __posProjectRoot = undefined; }
// Fix 11 — read the root from every plausible PluginInput shape. `worktree`
// can be the worktree object (getter-backed `.directory`), and newer builds
// add `location`/`project`.
export function ctxRoot(ctx) {
    return asDir(ctx?.directory) || asDir(ctx?.worktree) ||
        asDir(ctx?.location) || asDir(ctx?.project) || undefined;
}
// Fix 12 — where the host says THIS session's project lives (PluginInput
// .location / .project). ctxRoot() prefers directory/worktree, and those have
// been the serve daemon's cwd; this one is only the project, so it can be
// trusted even before .positronic/ exists (see setProjectRoot).
export function ctxProjectRoot(ctx) {
    return asDir(ctx?.location) || asDir(ctx?.project) || undefined;
}
// Fix 12 — locations that are NOT a project even though the host names them:
// the service's own setup arrives with location=$HOME, a daemon runs from its
// own cwd, and a parent container dir is always an ancestor of a project, never
// the project. Those stay untrusted, so they cannot steal the root from a real
// project; every other project location is claimable before its first init.
export function isNoiseDir(d) {
    const home = process.env.HOME || os.homedir();
    if (d === home || d === process.cwd())
        return true;
    const cur = __posProjectRoot;
    if (cur && cur !== d && cur.startsWith(d + "/"))
        return true; // ancestor of the claimed project
    return false;
}
// Fix 11 — explicit root for global installs on builds that pass no directory.
// One absolute path per line at ~/.config/positronic/project.
export function configRoot() {
    try {
        // Prefer $HOME (operator/test-visible) over os.homedir().
        const home = process.env.HOME || os.homedir();
        const p = path.join(home, ".config", "positronic", "project");
        const t = fs.readFileSync(p, "utf-8");
        for (const line of t.split("\n")) {
            const s = line.trim();
            if (s && !s.startsWith("#"))
                return s;
        }
        return undefined;
    }
    catch {
        return undefined;
    }
}
export function projectRoot() {
    return __posProjectRoot || process.env.POSITRONIC_PROJECT_DIR || configRoot() || undefined;
}
// Fix 10d — per-session directory via the SDK client (multi-project services).
// Stored from setupV2's PluginInput; sessionDir() resolves a sessionID to its
// project directory so one service stays correct across many projects.
// Fix 11 — cache sessionID→dir, and log once when the client is absent
// (silent no-op hid whether ctx.client even exists on the build).
let __posClient = undefined;
const __posSessionDirs = new Map();
let __posSessionDirNoClientLogged = false;
export function setPosClient(client) { __posClient = client; }
export function v2ResetSessionDirs() {
    __posSessionDirs.clear();
    __posSessionDirNoClientLogged = false;
    __posClient = undefined;
}
// Fix 14 — the same lookup must work on both host shapes: the 1.18/early-v2
// client (`client.session.get({ path: { id } })` → `{ data: { directory } }`)
// and the v2.3+ plugin context, which exposes the session domain directly
// (`ctx.session.get({ sessionID })` → SessionInfo with `location.directory`).
function sessionGetter() {
    const c = __posClient;
    const s = c?.session;
    if (s && typeof s.get === "function")
        return { fn: s.get, thisArg: s, style: "client" };
    if (c && typeof c.get === "function")
        return { fn: c.get, thisArg: c, style: "domain" };
    return undefined;
}
function sessionInfoDir(r) {
    return asDir(r?.data?.directory) || asDir(r?.directory) ||
        asDir(r?.data?.location) || asDir(r?.location) || undefined;
}
export async function sessionDir(id) {
    if (!id)
        return undefined;
    const cached = __posSessionDirs.get(id);
    if (cached)
        return cached;
    const g = sessionGetter();
    if (!g) {
        if (!__posSessionDirNoClientLogged) {
            __posSessionDirNoClientLogged = true;
            logIngest("sessionDir: no client");
        }
        return undefined;
    }
    // Pick the shape the host's API takes, then try progressively simpler forms.
    // session.get is read-only, so probing is safe.
    const args = g.style === "client"
        ? [{ path: { id } }, { id }, id]
        : [{ sessionID: id }, { id }, id];
    for (const arg of args) {
        try {
            const r = await g.fn.call(g.thisArg, arg);
            const d = sessionInfoDir(r);
            if (d) {
                if (__posSessionDirs.size > 5000)
                    __posSessionDirs.clear();
                __posSessionDirs.set(id, d);
                return d;
            }
        }
        catch { }
    }
    return undefined;
}
export function toolDir(args, ctx) {
    return asDir(args?.dir) || ctxProjectRoot(ctx) ||
        asDir(ctx?.directory) || asDir(ctx?.worktree) ||
        projectRoot() || projectDir() || process.cwd();
}
// Fix 14 — tool calls resolve their directory PER SESSION. A shared serve
// daemon calls setup() once per project, but __posProjectRoot is one global
// slot: the last setup wins, so a synchronous toolDir() could send project A's
// call into project B's brain. sessionDir() is the same per-session lookup live
// ingestion already uses. Order: explicit args.dir, the session's own project
// dir, the call's trusted project location, its directory/worktree, then the
// single-project global fallbacks (env/config/file-location/cwd).
export function ctxSessionID(ctx) {
    const s = (v) => (typeof v === "string" && v ? v : undefined);
    return s(ctx?.sessionID) || s(ctx?.sessionId) ||
        s(ctx?.session?.id) || s(ctx?.session?.sessionID) ||
        s(ctx?.info?.sessionID) || undefined;
}
export async function resolveToolDir(args, ctx) {
    const explicit = asDir(args?.dir);
    if (explicit)
        return explicit;
    const perSession = await sessionDir(ctxSessionID(ctx));
    if (perSession)
        return perSession;
    return ctxProjectRoot(ctx) ||
        asDir(ctx?.directory) || asDir(ctx?.worktree) ||
        projectRoot() || projectDir() || process.cwd();
}
function pai(argv, opts) {
    try {
        const r = spawnSync(paiPython(), ["-m", "positronic_ai", ...argv], {
            encoding: "utf-8",
            cwd: opts?.cwd,
            timeout: opts?.timeout ?? 60000,
        });
        if (r.status !== 0) {
            return { ok: false, json: null, error: (r.stderr || "").trim() || `exit ${r.status}` };
        }
        try {
            return { ok: true, json: JSON.parse(r.stdout || "{}") };
        }
        catch (e) {
            return { ok: false, json: null, error: `bad json: ${(r.stdout || "").slice(0, 200)}` };
        }
    }
    catch (e) {
        return { ok: false, json: null, error: e?.message };
    }
}
export const positronicCommands = [
    { title: "positronic:init", value: "positronic:init", description: "init .positronic/brains (warn if exists, --force)", slash: { name: "positronic:init" } },
    { title: "positronic:info", value: "positronic:info", description: "positronic info --json", slash: { name: "positronic:info" } },
    { title: "positronic:stats", value: "positronic:stats", description: "federated brain stats", slash: { name: "positronic:stats" } },
    { title: "positronic:config", value: "positronic:config", description: "get/set .positronic/config.json", slash: { name: "positronic:config" } },
    { title: "positronic:brain-test", value: "positronic:brain-test", description: "probe new_event -> activate smoke", slash: { name: "positronic:brain-test" } },
    { title: "positronic:llm-stat", value: "positronic:llm-stat", description: "bge/llama tier health", slash: { name: "positronic:llm-stat" } },
    { title: "positronic:llm-setup", value: "positronic:llm-setup", description: "tier guide (1 lexical, 2 remote, 3 local 606MB)", slash: { name: "positronic:llm-setup" } },
    { title: "positronic:update", value: "positronic:update", description: "deferred update --check/--tail/--status", slash: { name: "positronic:update" } },
    { title: "positronic:delete", value: "positronic:delete", description: "delete brain (warn, --force)", slash: { name: "positronic:delete" } },
    { title: "positronic:query", value: "positronic:query", description: "query brain (text/FTS5/SQL/anchors/objects/sightings)", slash: { name: "positronic:query" } },
    { title: "positronic:prune", value: "positronic:prune", description: "run τ-decay pruning on the live brain", slash: { name: "positronic:prune" } },
    { title: "positronic:consolidate", value: "positronic:consolidate", description: "write a consolidation summary event", slash: { name: "positronic:consolidate" } },
];
function logIngest(msg) {
    try {
        const dir = path.join(os.homedir(), ".cache", "positronic");
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(path.join(dir, "ingest.log"), `[${new Date().toISOString()}] ${msg}\n`);
    }
    catch { }
}
async function ingestLive(partsToIngest, dirHint, role = "assistant") {
    const text = partsToIngest.join("\n").slice(0, 4000).trim();
    if (!text) {
        logIngest("ingest skip: empty text");
        return;
    }
    const dir = dirHint || projectRoot() || projectDir() || process.cwd();
    // live flag + brain list come from PAI config (never loadConfig locally)
    const cfg = pai(["config", "--json"], { cwd: dir });
    if (!cfg.ok) {
        logIngest(`ingest skip: config failed dir=${dir} err=${cfg.error}`);
        return;
    }
    if (cfg.json.live === false) {
        logIngest(`ingest skip: live=false dir=${dir}`);
        return;
    }
    if (role === "user" && cfg.json.capture_user !== true) {
        logIngest(`ingest skip: user message, capture_user=false dir=${dir}`);
        return;
    }
    const brains = cfg.json.brains || {};
    if (Object.keys(brains).length === 0) {
        logIngest(`ingest skip: no brains dir=${dir}`);
        return;
    }
    const brainName = Object.keys(brains)[0];
    try {
        const r = pai(["ingest", "--text=" + text, "--arousal", "0.5", "--brain", brainName, "--role", role], { cwd: dir, timeout: 60000 });
        logIngest(`ingest done role=${role} brain=${brainName} dir=${dir} len=${text.length} ok=${r.ok} out=${JSON.stringify(r.json ?? r.error).slice(0, 200)}`);
    }
    catch (e) {
        logIngest(`ingest exception role=${role} brain=${brainName} err=${e?.message}`);
    }
}
function logPrune(msg) {
    try {
        const dir = path.join(os.homedir(), ".cache", "positronic");
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(path.join(dir, "prune.log"), `[${new Date().toISOString()}] ${msg}\n`);
    }
    catch { }
}
// Compose a content-carrying consolidation marker from engram's own selection
// machinery: recent anchor episodes (salience >= anchor_salience) + the recent
// object graph. Falls back to the bare session id when the span has no anchors.
const ANCHOR_SQL = "SELECT json_extract(features_json,'$.body_text') t FROM episode WHERE is_anchor=1 AND kind='message' ORDER BY tau DESC LIMIT 4";
const OBJECT_SQL = "SELECT canonical_name FROM object ORDER BY COALESCE(last_seen_tau,first_seen_tau) DESC LIMIT 8";
export function composeMarker(dir, sessionID) {
    const anchors = pai(["query", "--sql", ANCHOR_SQL, "--json"], { cwd: dir });
    const frags = (anchors.ok && Array.isArray(anchors.json?.results))
        ? anchors.json.results.map((r) => r?.t).filter((t) => typeof t === "string" && t.length > 0)
        : [];
    if (frags.length === 0)
        return `session compacted ${sessionID}`.trim();
    const objs = pai(["query", "--sql", OBJECT_SQL, "--json"], { cwd: dir });
    const names = (objs.ok && Array.isArray(objs.json?.results))
        ? objs.json.results.map((r) => r?.canonical_name).filter((n) => typeof n === "string")
        : [];
    let text = frags.slice(0, 4).join(" | ");
    if (names.length)
        text += ` objects: ${names.slice(0, 8).join(", ")}`;
    return text.slice(0, 1000);
}
async function compactBrain(dir, sessionID) {
    try {
        const cfg = pai(["config", "--json"], { cwd: dir });
        if (cfg.ok && cfg.json && cfg.json.live === false) {
            logPrune(`compact skip: live=false dir=${dir}`);
            return;
        }
        const pr = pai(["prune", "--json"], { cwd: dir });
        logPrune(`compact prune dir=${dir} ok=${pr.ok} ${JSON.stringify(pr.json ?? pr.error).slice(0, 200)}`);
        const marker = composeMarker(dir, sessionID);
        if (marker) {
            const cr = pai(["consolidate", "--text=" + marker, "--arousal", "0.3"], { cwd: dir });
            logPrune(`compact marker dir=${dir} ok=${cr.ok} len=${marker.length} ${JSON.stringify(cr.json ?? cr.error).slice(0, 200)}`);
        }
    }
    catch (e) {
        logPrune(`compact exception dir=${dir} err=${e?.message}`);
    }
}
// Post-compaction brain-first reminder. The `context` session hook edits
// only the OUTGOING model call — never persisted history — so the reminder
// text itself can never be ingested into the brain. Exposure is bounded:
// each compacted session gets BRAIN_REMINDER_BUDGET injections, then
// silence. (Unbounded injection risks the model echoing the rule into
// ingested answers, and per-model reactions to injected instructions are
// unpredictable — so: short text, post-compaction only, then stop.)
export const BRAIN_REMINDER_BUDGET = 2;
export const BRAIN_REMINDER_TEXT = "Memory rule: query the positronic brain (positronic_recall / positronic_query) before answering project questions — do not re-derive from files what the brain holds.";
const __reminderBudget = new Map();
export function markCompacted(sessionID) {
    if (sessionID) {
        __reminderBudget.set(String(sessionID), BRAIN_REMINDER_BUDGET);
        logIngest(`reminder armed session=${sessionID} budget=${BRAIN_REMINDER_BUDGET}`);
    }
}
export function takeReminder(sessionID) {
    const k = String(sessionID || "");
    if (!k)
        return null;
    const left = __reminderBudget.get(k);
    if (!left)
        return null;
    if (left <= 1)
        __reminderBudget.delete(k);
    else
        __reminderBudget.set(k, left - 1);
    logIngest(`reminder inject session=${k} left=${Math.max(left - 1, 0)}`);
    return BRAIN_REMINDER_TEXT;
}
export function v2ResetReminders() { __reminderBudget.clear(); }
export function registerReminderHook(ctx) {
    try {
        if (globalThis.__positronicReminderHook)
            return true;
        if (typeof ctx?.session?.hook !== "function") {
            logIngest("reminder hook unsupported (no ctx.session.hook)");
            return false;
        }
        void ctx.session.hook("context", (event) => {
            try {
                const text = takeReminder(event?.sessionID);
                if (text && Array.isArray(event?.system))
                    event.system.push({ type: "text", text });
            }
            catch { }
        });
        globalThis.__positronicReminderHook = true;
        logIngest("reminder hook registered");
        return true;
    }
    catch (e) {
        logIngest("reminder hook err " + ((e && e.message) || e));
        return false;
    }
}
// Collect assistant-message text for ingestion, deliberately EXCLUDING
// reasoning/thinking parts: they are process, not decision. The answer part
// already carries the conclusion; ingesting the reasoning trace would let a
// future recall surface a discarded hypothesis as if it were a decision.
// Exported for tests.
export function isReasoningPart(p) {
    return typeof p?.type === "string" && p.type === "reasoning";
}
export function collectAssistantText(outParts, msg) {
    const parts = [];
    for (const p of outParts || []) {
        if (isReasoningPart(p))
            continue;
        if (typeof p?.text === "string" && p.text.trim())
            parts.push(p.text);
        if (typeof p?.part?.text === "string" && !isReasoningPart(p.part))
            parts.push(p.part.text);
    }
    if (msg && typeof msg?.text === "string")
        parts.push(msg.text);
    return parts;
}
async function pluginFactory(_input) {
    return {
        // chat.message is the correct hook for live ingestion in opencode 1.18+ (event bus only has session.*)
        "chat.message": async (_input, output) => {
            try {
                const msg = output?.message;
                const outParts = output?.parts || [];
                // Collect answer text, skipping reasoning parts (see collectAssistantText).
                const parts = collectAssistantText(outParts, msg);
                // Capture both sides: ingest user AND assistant messages, role-tagged.
                // User-side capture is gated by config capture_user (privacy).
                const role = msg?.role || msg?.info?.role || "assistant";
                const isUser = String(role).toLowerCase() === "user";
                if (parts.length === 0) {
                    logIngest(`chat.message no parts session=${_input?.sessionID}`);
                    return;
                }
                logIngest(`chat.message ingest role=${role} len=${parts.join("\n").length} session=${_input?.sessionID}`);
                const msgDir = _input?.directory || _input?.workspace?.directory ||
                    (await sessionDir(_input?.sessionID)) ||
                    projectRoot() || projectDir() || process.cwd();
                await ingestLive(parts, msgDir, isUser ? "user" : "assistant");
            }
            catch (e) {
                logIngest(`chat.message exception ${e?.message}`);
            }
        },
        // Generic event — session lifecycle (session.created etc) — keep for diagnostics
        event: async ({ event }) => {
            const t = event?.type;
            if (!t)
                return;
            logIngest(`event type=${t} dir=${process.cwd()}`);
            if (t === "session.created") {
                const dir = event?.properties?.directory || event?.directory ||
                    (await sessionDir(event?.properties?.sessionID || event?.sessionID)) ||
                    projectRoot() || projectDir() || process.cwd();
                const probe = pai(["info", "--json"], { cwd: dir });
                logIngest(`session.created info probe dir=${dir} ok=${probe.ok}`);
                return;
            }
            if (t === "session.compacted" || t === "session.compaction.ended") {
                const sessionID = event?.properties?.sessionID || "";
                const dir = event?.properties?.info?.directory || event?.properties?.directory || event?.directory ||
                    (await sessionDir(sessionID)) || projectRoot() || projectDir() || process.cwd();
                void compactBrain(dir, sessionID);
                return;
            }
            // Fallback: legacy message.* events if bus still emits them (pre-1.18 compat)
            if (t.startsWith("message.")) {
                const props = event?.properties || event;
                const role = props?.role || props?.message?.role || (props?.part?.type === "text" ? "assistant" : undefined);
                if (role && String(role).toLowerCase() === "user") {
                    logIngest(`event skip: role=user type=${t}`);
                    return;
                }
                const parts = [];
                const collect = (m) => {
                    if (!m)
                        return;
                    if (typeof m?.text === "string" && m?.type !== "reasoning")
                        parts.push(m.text);
                    if (typeof m?.content === "string")
                        parts.push(m.content);
                    if (Array.isArray(m?.parts))
                        m.parts.forEach((p) => { if (p?.type !== "reasoning" && typeof p?.text === "string")
                            parts.push(p.text);
                        else if (typeof p === "string")
                            parts.push(p); });
                    if (Array.isArray(m?.message?.parts))
                        m.message.parts.forEach((p) => { if (p?.type !== "reasoning" && typeof p?.text === "string")
                            parts.push(p.text); });
                    if (typeof m?.properties?.part?.text === "string")
                        parts.push(m.properties.part.text);
                    if (typeof m?.properties?.delta === "string")
                        parts.push(m.properties.delta);
                };
                collect(props);
                collect(props?.message);
                collect(props?.part);
                if (parts.length === 0) {
                    logIngest(`event ${t} no parts text`);
                    return;
                }
                const evDir = props?.directory || event?.directory ||
                    (await sessionDir(props?.sessionID || event?.sessionID)) ||
                    projectRoot() || projectDir() || process.cwd();
                await ingestLive(parts, evDir);
            }
        },
        tool: {
            "positronic.init": {
                description: "init .positronic/brains (warn if exists, --force to overwrite; --live/--no-live)",
                args: {
                    brain: z.string().optional().describe("brain name (default postronic)"),
                    profile: z.string().optional().describe("retention balanced|long_term|archival|short_term"),
                    embed: z.string().optional().describe("embed lexical|local|remote"),
                    force: z.boolean().optional().describe("overwrite existing brain"),
                    live: z.boolean().optional().describe("enable live ingestion (false for --no-live)"),
                    dir: z.string().optional().describe("project directory"),
                    brains: z.array(z.object({ name: z.string(), profile: z.string(), embed: z.string() })).optional().describe("explicit brains array (advanced)"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    let brains = args?.brains;
                    if ((!brains || (Array.isArray(brains) && brains.length === 0)) && (args?.brain || args?.profile || args?.embed)) {
                        brains = [{ name: args.brain || "postronic", profile: args.profile || "balanced", embed: args.embed || "lexical" }];
                    }
                    const argv = ["init"];
                    if (Array.isArray(brains) && brains.length > 0) {
                        for (const b of brains) {
                            argv.push("--brain", b.name, "--profile", b.profile || "balanced", "--embed", b.embed || "lexical");
                        }
                    }
                    if (args?.force)
                        argv.push("--force");
                    if (args?.live === true)
                        argv.push("--live");
                    if (args?.live === false)
                        argv.push("--no-live");
                    argv.push("--json");
                    const r = pai(argv, { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.recall": {
                description: "fused recall across federated brains",
                args: {
                    dir: z.string().optional().describe("project directory"),
                    text: z.string().describe("query text"),
                    k: z.number().optional().describe("top-k"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const r = pai(["recall", "--text=" + (args?.text ?? ""), "--k", String(args?.k ?? 8), "--json"], { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.ask": {
                description: "object dossier",
                args: {
                    dir: z.string().optional().describe("project directory"),
                    object: z.string().describe("object name"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const r = pai(["ask", "--text=" + (args?.object ?? ""), "--json"], { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.info": {
                description: "positronic info --json (version, ENGRAM_TAG, brains, tiers)",
                args: {
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const r = pai(["info", "--json"], { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.stats": {
                description: "federated stats --json (episodes per brain)",
                args: {
                    brain: z.string().optional().describe("brain name"),
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const argv = ["stats"];
                    if (args?.brain)
                        argv.push("--brain", args.brain);
                    argv.push("--json");
                    const r = pai(argv, { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.config": {
                description: "get/set .positronic/config.json (profile confirm gate, PII blocked)",
                args: {
                    brain: z.string().optional().describe("brain name"),
                    key: z.string().optional().describe("config key"),
                    value: z.string().optional().describe("config value"),
                    confirm: z.boolean().optional().describe("confirm overwrite"),
                    showSecrets: z.boolean().optional().describe("reveal remote_key in set response"),
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const argv = ["config"];
                    if (args?.key)
                        argv.push(args.key);
                    if (args?.value)
                        argv.push(args.value);
                    if (args?.brain)
                        argv.push("--brain", args.brain);
                    if (args?.confirm)
                        argv.push("--confirm");
                    if (args?.showSecrets)
                        argv.push("--show-secrets");
                    argv.push("--json");
                    const r = pai(argv, { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.brain-test": {
                description: "smoke probe new_event -> activate",
                args: {
                    brain: z.string().optional().describe("brain name"),
                    k: z.number().optional().describe("top-k"),
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const argv = ["brain-test", ...(args?.brain ? ["--brain", args.brain] : []), "--k", String(args?.k ?? 3)];
                    argv.push("--json");
                    const r = pai(argv, { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.llm-stat": {
                description: "bge/llama tier health",
                args: {
                    dir: z.string().optional().describe("project directory"),
                },
                // cwd matters: PAI reads `embed.local_url` from the project config in
                // its cwd, so without it this probe health-checks whatever directory
                // the service happens to run in — not this project's embedding server.
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const r = pai(["llm-stat", "--json"], { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.llm-setup": {
                description: "tier guide (606MB bge-m3)",
                args: {
                    tier: z.string().optional().describe("tier 1|2|3"),
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const r = pai(["llm-setup", "--tier", args?.tier || "3", "--json"], { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.update": {
                description: "deferred update --check/--status/--tail",
                args: {
                    check: z.boolean().optional().describe("check for update"),
                    pin: z.string().optional().describe("pin version"),
                    status: z.string().optional().describe("job id"),
                    tail: z.number().optional().describe("tail lines"),
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const argv = ["update"];
                    if (args?.check)
                        argv.push("--check");
                    if (args?.pin)
                        argv.push("--pin", String(args.pin));
                    if (args?.status)
                        argv.push("--status", String(args.status));
                    if (args?.tail !== undefined)
                        argv.push("--tail", String(args.tail));
                    argv.push("--json");
                    const r = pai(argv, { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.delete": {
                description: "delete brain (warn, --force to confirm)",
                args: {
                    brain: z.string().optional().describe("brain name"),
                    force: z.boolean().optional().describe("confirm delete"),
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const argv = ["delete"];
                    if (args?.brain)
                        argv.push("--brain", args.brain);
                    if (args?.force)
                        argv.push("--force");
                    argv.push("--json");
                    const r = pai(argv, { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.query": {
                description: "query brain: text/FTS, --sql, --anchors, --objects, --sightings",
                args: {
                    brain: z.string().optional().describe("brain name"),
                    text: z.string().optional().describe("query text"),
                    query: z.string().optional().describe("alias for text"),
                    sql: z.string().optional().describe("SQL query"),
                    cue: z.string().optional().describe("cue text"),
                    objects: z.boolean().optional().describe("list objects"),
                    anchors: z.boolean().optional().describe("list anchors"),
                    sightings: z.boolean().optional().describe("list sightings"),
                    k: z.number().optional().describe("top-k"),
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const argv = ["query"];
                    const qtext = args?.text || args?.query;
                    if (qtext)
                        argv.push("--text=" + qtext);
                    if (args?.sql)
                        argv.push("--sql", args.sql);
                    if (args?.cue)
                        argv.push("--cue", args.cue);
                    if (args?.objects)
                        argv.push("--objects");
                    if (args?.anchors)
                        argv.push("--anchors");
                    if (args?.sightings)
                        argv.push("--sightings");
                    if (args?.k)
                        argv.push("--k", String(args.k));
                    if (args?.brain)
                        argv.push("--brain", args.brain);
                    argv.push("--json");
                    const r = pai(argv, { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.prune": {
                description: "run τ-decay pruning on the live brain",
                args: {
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const r = pai(["prune", "--json"], { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
            "positronic.consolidate": {
                description: "write a consolidation summary event",
                args: {
                    text: z.string().describe("summary text"),
                    arousal: z.number().optional().describe("arousal 0..1 (default 0.4)"),
                    brain: z.string().optional().describe("brain name"),
                    dir: z.string().optional().describe("project directory"),
                },
                execute: async (args, ctx) => {
                    const dir = await resolveToolDir(args, ctx);
                    const argv = ["consolidate", "--text=" + (args?.text || "")];
                    if (args?.arousal !== undefined)
                        argv.push("--arousal", String(args.arousal));
                    if (args?.brain)
                        argv.push("--brain", args.brain);
                    argv.push("--json");
                    const r = pai(argv, { cwd: dir });
                    return JSON.stringify(r.ok ? r.json : { error: r.error });
                },
            },
        },
        __positronic: {
            async recall(dir, text, k = 8) {
                const r = pai(["recall", "--text=" + (text ?? ""), "--k", String(k), "--json"], { cwd: dir });
                return r.ok ? r.json : [];
            },
            async ask(dir, objectName) {
                const r = pai(["ask", "--text=" + (objectName ?? ""), "--json"], { cwd: dir });
                return r.ok ? r.json : { found: false, episodes: [] };
            },
        },
    };
}
const plugin = pluginFactory;
// ---------------------------------------------------------------------------
// v2 (opencode 2.x) entry - opencode 1.18 path above is UNTOUCHED.
// v2 loads `default { id, setup }`; tools register via ctx.tool.transform
// with { name, description, inputSchema, execute }; lifecycle/message flow
// arrives as event streams. Tool bodies + PAI bridge are shared verbatim.
// NOTE on the default export below: the tested reference (port/index-v2.js)
// replaced `export default pluginModule` outright. This merge keeps a
// DUAL shape `{ id, server, setup }` instead — `server` keeps the 1.18
// PluginModule path and tests/commands.test.ts + tests/test_plugin.ts green,
// `setup` lights up the 2.x path. If 2.x ever rejects the extra `server`
// key, drop it (one-line change) to match the reference exactly.
// ---------------------------------------------------------------------------
export function toInputSchema(args) {
    try {
        if (args && typeof args === "object" && !Array.isArray(args)) {
            // already a ZodObject (has .parse)? use it directly
            if (typeof args.parse === "function")
                return args;
            return z.object(args);
        }
    }
    catch { /* fall through to empty schema */ }
    return z.object({});
}
export function wrapExecute(fn) {
    return async (args, context) => {
        const raw = await fn(args, context);
        // v2 fix: the 2.0 tool bridge requires execute() to resolve to an OBJECT
        // and reads .content from it ("Te is not an Object" if given a string).
        // v1 verbs return bare strings/arrays, so normalize here.
        if (typeof raw === "string")
            return { content: [{ type: "text", text: raw }] };
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
            if (raw.content !== undefined)
                return raw;
            let text;
            try {
                text = JSON.stringify(raw);
            }
            catch {
                text = String(raw);
            }
            return { ...raw, content: [{ type: "text", text }] };
        }
        let t;
        try {
            t = JSON.stringify(raw);
        }
        catch {
            t = String(raw);
        }
        return { content: [{ type: "text", text: t }] };
    };
}
export function v2get(obj, ...paths) {
    for (const p of paths) {
        let cur = obj, ok = true;
        for (const k of p) {
            cur = cur == null ? undefined : cur[k];
            if (cur === undefined) {
                ok = false;
                break;
            }
        }
        if (ok)
            return cur;
    }
    return undefined;
}
// Shared once-only assistant ingest across BOTH event vocabularies: a service
// emits message.updated deltas AND session.text.ended for the same turn, so
// without a common guard each final segment would encode twice. Key is the
// normalized text; the set is bounded for long-lived services.
const __posIngestSeen = new Set();
export function v2ResetIngestState() { __posIngestSeen.clear(); }
export async function ingestAssistantOnce(text, dir, tag) {
    if (typeof text !== "string")
        return;
    const norm = text.replace(/\s+/g, " ").trim();
    if (!norm)
        return;
    const key = dir + "\n" + norm;
    if (__posIngestSeen.has(key)) {
        logIngest(`v2 ${tag} dedupe skip len=${text.length}`);
        return;
    }
    if (__posIngestSeen.size >= 5000)
        __posIngestSeen.clear();
    __posIngestSeen.add(key);
    logIngest(`v2 ${tag} ingest len=${text.length}`);
    await ingestLive([text], dir, "assistant");
}
export async function handleV2Event(ev) {
    try {
        const t = ev && ev.type;
        if (!t)
            return;
        const props = (ev && (ev.data !== undefined ? ev.data : (ev.properties !== undefined ? ev.properties : ev))) || {};
        // Fix 13 — every event carries the project it belongs to: the envelope
        // has `location.directory` (and session events repeat it in data.location).
        // A multi-project service re-claims the global projectRoot() whenever any
        // other project sets up, so falling back to it ingests this session's
        // messages into whichever project set up last.
        // The event's own location wins over the shared root; without it this is
        // unchanged.
        const evDir = asDir(ev && ev.location) || asDir(v2get(props, ["location"]));
        const cwd = process.cwd();
        // --- stable v2 vocabulary: session.* events (only vocabulary on 2.0.2+ service) ---
        if (t === "session.text.ended") {
            const txt = typeof props.text === "string" ? props.text : "";
            const d = props.directory || evDir || (await sessionDir(ctxSessionID(props))) ||
                projectRoot() || projectDir() || cwd;
            await ingestAssistantOnce(txt, d, t);
            return;
        }
        if (t === "session.compacted" || t === "session.compaction.ended") {
            const sessionID = props.sessionID || v2get(props, ["session", "id"], ["id"]) || "";
            const cdir = props.directory || evDir || (await sessionDir(String(sessionID))) ||
                projectRoot() || projectDir() || cwd;
            markCompacted(String(sessionID));
            void compactBrain(cdir, String(sessionID));
            return;
        }
        if (t === "session.execution.succeeded")
            return; // terminal noise, nothing to do
        if (t === "session.created") {
            const dir = v2get(props, ["directory"], ["info", "directory"], ["session", "directory"]) ||
                evDir || (await sessionDir(props.sessionID || v2get(props, ["session", "id"], ["id"]))) ||
                projectRoot() || projectDir() || cwd;
            const probe = pai(["info", "--json"], { cwd: dir });
            logIngest("v2 session.created info probe dir=" + dir + " ok=" + probe.ok);
            return;
        }
        // --- legacy beta vocabulary: message.* (standalone `run` emits these; a
        // service pairs them with session.text.ended — the shared set above keeps
        // exactly-once across both, so this path stays enabled).
        if (typeof t === "string" && t.startsWith("message.")) {
            const msg = (props && (props.message || props.part)) || props;
            const role = String((msg && (msg.role || (msg.info && msg.info.role))) || props.role || "assistant").toLowerCase();
            if (role === "user")
                return;
            const parts = collectAssistantText(props.parts || msg.parts || [], msg);
            const delta = v2get(props, ["delta"], ["part", "delta"]);
            if (typeof delta === "string" && delta)
                parts.push(delta);
            if (parts.length === 0)
                return;
            const sid = ctxSessionID(props) ||
                v2get(props, ["message", "sessionID"], ["part", "sessionID"]);
            await ingestAssistantOnce(parts.join("\n"), v2get(props, ["directory"], ["session", "directory"]) || evDir ||
                (await sessionDir(sid)) || projectRoot() || projectDir() || cwd, t);
            return;
        }
        return;
    }
    catch (e) {
        logIngest("v2 event exception " + (e && e.message));
    }
}
export async function setupV2(ctx) {
    // Fix 10 — PluginInput.directory/worktree is authoritative; env wins if set.
    // asDir: worktree may arrive as an object — only strings stick.
    // Fix 12 — the session's project location is trusted (claimable before the
    // project has been `positronic init`ed); directory/worktree are not, because
    // a multi-project service has passed its own cwd there.
    const envRoot = process.env.POSITRONIC_PROJECT_DIR;
    const locRoot = ctxProjectRoot(ctx);
    if (envRoot) {
        setProjectRoot(envRoot, { trusted: true });
    }
    else if (locRoot && !isNoiseDir(locRoot)) {
        setProjectRoot(locRoot, { trusted: true });
    }
    else {
        setProjectRoot(ctxRoot(ctx), { trusted: false });
    }
    const posClient = ctx && (ctx.client || ctx.session);
    if (posClient)
        setPosClient(posClient);
    // Fix 11 diagnostics: beta builds may pass an empty ctx — surface exactly
    // what is available so the global-install root question is answerable.
    // JSON.stringify hides getters/class props, so probe keys + candidate reads.
    const probe = (v) => {
        if (v == null)
            return String(v);
        if (typeof v !== "object")
            return `${typeof v}:${String(v).slice(0, 40)}`;
        let keys = "";
        try {
            keys = Object.keys(v).slice(0, 8).join("|");
        }
        catch {
            keys = "?";
        }
        return `obj{${keys}}`;
    };
    logIngest(`v2 setup keys=${Object.keys(ctx || {}).join(",")} client=${typeof ctx?.client} session=${typeof ctx?.session} event=${typeof ctx?.event} tool=${typeof ctx?.tool}`);
    logIngest(`v2 setup probes directory=${probe(ctx?.directory)} worktree=${probe(ctx?.worktree)} location=${probe(ctx?.location)} project=${probe(ctx?.project)} client=${probe(ctx?.client)}`);
    logIngest(`v2 setup asDir dir=${asDir(ctx?.directory)} worktree=${asDir(ctx?.worktree)} location=${asDir(ctx?.location)} project=${asDir(ctx?.project)} ctxRoot=${ctxRoot(ctx)}`);
    logIngest(`v2 project root=${projectRoot() || "(unresolved)"} (env=${process.env.POSITRONIC_PROJECT_DIR ? "set" : "unset"} config=${configRoot() ? "set" : "unset"})`);
    const v1 = await pluginFactory({});
    const defs = (v1 && v1.tool) || {};
    try {
        await ctx.tool.transform(async (editor) => {
            // NOTE: `const` in for..of binds per iteration — each tool keeps its
            // own def (the reference needed a factory because its loop used `var`).
            for (const [name, d] of Object.entries(defs)) {
                editor.add({
                    name,
                    description: d.description || name,
                    inputSchema: toInputSchema(d.args),
                    execute: wrapExecute(d.execute),
                });
            }
            logIngest("v2 tools registered");
        });
    }
    catch (e) {
        logIngest("v2 tool register err " + (e && e.message));
    }
    // Post-compaction brain-first reminder (bounded context hook — see
    // registerReminderHook; no-op with a log line when the host lacks it).
    registerReminderHook(ctx);
    // Fix 9 — slash commands via ctx.command.transform, GUARDED. Older beta
    // builds lack editor.add on commands and a raw call aborts the whole plugin
    // load; v2.0.2 supports .add. Each command re-prompts its verb (steer).
    try {
        if (ctx.command && typeof ctx.command.transform === "function") {
            await ctx.command.transform((editor) => {
                if (!editor || typeof editor.add !== "function") {
                    logIngest("v2 command editor.add unavailable, skip");
                    return;
                }
                for (const cmd of positronicCommands) {
                    const c = cmd;
                    const cname = String(c.value || c.title);
                    editor.add({
                        name: cname,
                        description: String(c.description || cname),
                        execute: (function (cc) {
                            return async (inv) => {
                                const text = "/positronic " + cc.value + (inv && inv.prompt && inv.prompt.text ? " " + inv.prompt.text : "");
                                try {
                                    await ctx.session.prompt({ sessionID: inv && inv.sessionID, text, delivery: (inv && inv.delivery) || "steer" });
                                }
                                catch (e) {
                                    logIngest("v2 command prompt err " + (e && e.message));
                                }
                            };
                        })(c),
                    });
                }
                logIngest(`v2 commands registered (${positronicCommands.length})`);
            });
        }
    }
    catch (e) {
        logIngest("v2 command register err " + (e && e.message));
    }
    // Fix 8 — ONE subscription: subscribe() does not filter by argument, so
    // per-type pumps fanned every event out N× (dedupe hid it for ingest, but
    // probes/compactions ran N×). Guard re-entrant setup with an
    // AbortController and return its cleanup.
    if (globalThis.__positronicV2Abort) {
        logIngest("v2 event pump already running, skip");
        return () => { };
    }
    // Check-and-set is synchronous (no await between), so concurrent setup()
    // calls can't both start pumps — the second sees the first's guard.
    const controller = new AbortController();
    globalThis.__positronicV2Abort = controller;
    (async () => {
        try {
            const stream = await ctx.event.subscribe({ signal: controller.signal });
            for await (const ev of stream) {
                await handleV2Event(ev);
            }
        }
        catch (e) {
            logIngest("v2 subscribe err " + (e && e.message));
            if (globalThis.__positronicV2Abort === controller) {
                globalThis.__positronicV2Abort = undefined;
            }
        }
    })();
    // Clearing the global on cleanup: without this, an unload→reload cycle in
    // the same process would hit the guard above with no pump running (zombie).
    return () => {
        try {
            controller.abort();
        }
        finally {
            if (globalThis.__positronicV2Abort === controller)
                globalThis.__positronicV2Abort = undefined;
        }
    };
}
// Support both Plugin (function) and PluginModule ({server}) exports — opencode 1.18+ prefers PluginModule.
// `setup` is the opencode 2.x entry (see v2 block above).
// patch-2 keeps the DUAL shape deliberately: its reference drops `server` for
// pure-v2, but that breaks the 1.18 path and shape tests for zero 2.x gain
// (proven harmless on live 2.0.2).
const pluginModule = { id: "positronic-opencode-plugin", server: pluginFactory, setup: setupV2 };
export const tui = async (api, _opts, _meta) => {
    const cmds = [...positronicCommands];
    try {
        if (api?.command?.register)
            api.command.register(() => cmds);
    }
    catch { }
    try {
        if (api?.keymap?.registerLayer) {
            api.keymap.registerLayer({
                commands: cmds.map((c) => ({ name: c.value, description: c.description })),
                bindings: [],
            });
        }
    }
    catch { }
};
export { plugin };
export default pluginModule;
