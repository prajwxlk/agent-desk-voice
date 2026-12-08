/**
 * The desk server: one long-lived process that owns the Native engine, talks to
 * Claude Code, and serves the UI. Binds to 127.0.0.1 only.
 */
import express from "express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DeskActions } from "./actions.ts";
import { FileClaims } from "./claims.ts";
import { backup } from "./backup.ts";
import { apiRouter } from "./api.ts";
import { RealClaude, type ClaudeCli } from "./claude.ts";
import { loadConfig } from "./config.ts";
import { NativeEngine, type EngineClient } from "./engine.ts";
import { EventHub } from "./events.ts";
import { hooksRouter } from "./hooks.ts";
import { acquireLock, LockError } from "./lock.ts";
import { DeskTools, mcpRouter } from "./mcp.ts";
import { DeskRepo, type SessionRow } from "./native/repo.ts";
import { DB_PATH, PID_FILE, ROOT, SERVER_HOST, SERVER_PORT, engineBinary, enginePin } from "./paths.ts";
import { PermissionBroker } from "./permissions.ts";
import { PlaywrightShots, type ShotService } from "./shots.ts";
import { DeskView, LiveStore } from "./state.ts";
import { SessionWatcher } from "./watcher.ts";
import { HostedSessions } from "./hosted.ts";
import { AlertWatcher } from "./alerts.ts";

const log = (s: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);

export interface DeskServerOptions {
  engine?: EngineClient;
  claude?: ClaudeCli;
  shots?: ShotService | null;
  port?: number;
  lockFile?: string;
  watch?: boolean;
}

export async function startDeskServer(opts: DeskServerOptions = {}) {
  const release = acquireLock(opts.lockFile ?? PID_FILE);
  const pin = enginePin();
  const config = loadConfig();
  const engine =
    opts.engine ??
    new NativeEngine({ binary: engineBinary(), dbPath: DB_PATH, surface: pin.surface, log: (l) => log(`[engine] ${l}`) });
  const claude = opts.claude ?? new RealClaude();
  const shots = opts.shots === undefined ? new PlaywrightShots() : opts.shots;
  let server: import("node:http").Server | undefined;
  let watcher: SessionWatcher | undefined;
  let hosted: HostedSessions | undefined;
  let alerts: AlertWatcher | undefined;
  const hub = new EventHub();
  const live = new LiveStore();
  const permissions = new PermissionBroker(live, (id) => hub.changed({ type: "session", sessionId: id }));

  const shutdown = async () => {
    watcher?.stop();
    alerts?.stop();
    // Session hosts keep running: the next desk server finds them again.
    hosted?.driver.detachAll();
    permissions.cancelAll();
    hub.close();
    // Close open connections too (a hook mid-request, a stream): close() alone waits for them.
    await new Promise<void>((res) => {
      if (!server) return res();
      server.close(() => res());
      server.closeAllConnections?.();
    });
    await shots?.close().catch(() => {});
    await engine.stop().catch(() => {});
    release();
  };

  try {
    await engine.start();
    const repo = new DeskRepo(engine);
    await repo.ensureRoots();
    const view = new DeskView(repo, live, config.permissionMode);
    hosted = new HostedSessions(repo, live, permissions, log);
    const actions = new DeskActions(repo, claude, live, config, log, hosted);
    hosted.onTurnOver = (id) => void actions.deliverPending(id);
    alerts = new AlertWatcher(view, hub, log);

    const notify = (sessionId?: string) => {
      hub.changed({ type: "sessions" });
      if (sessionId) hub.changed({ type: "session", sessionId });
      alerts?.schedule();
    };
    repo.onChange = ({ role, id }) => (role === "context" ? hub.changed({ type: "notes" }) : notify(id));
    live.on("change", (id: string) => notify(id));
    live.on("activity", (id: string, activity) => hub.send({ type: "activity", sessionId: id, activity }));

    const tools = new DeskTools(repo, live, shots, (id) => notify(id));

    // --- claims --- File claims in Native: claimed before each edit, given back when its task or the session is done.
    const claims = new FileClaims(repo, live, log);
    claims.deliver = (id) => void actions.deliverPending(id);
    claims.onChange = (id) => notify(id);
    actions.onSessionDone = (id, why) => claims.releaseAll(id, why);
    tools.onFinish = (id) => claims.releaseAll(id, "the session reported that it is done");
    tools.onTaskEnd = (id, task, status) => claims.releaseTask(id, task, status);
    view.heldFiles = (id) => claims.heldBy(id);
    const missingAfterShot = async (s: SessionRow): Promise<string | null> => {
      const [items, pairs] = await Promise.all([repo.listItems(s.id), repo.listShots(s.id)]);
      const missing = items.filter(
        (i) => i.origin === "asked" && i.lifecycle === "completed" && i.visible !== false && !pairs.some((p) => p.changeId === i.id && p.after),
      );
      if (!missing.length) return null;
      const names = missing.map((i) => `"${i.title}"`).join(", ");
      return `These visible tasks are marked done with no after picture: ${names}. For each, call desk_shot with when: "after" for the page it changed. If a task changed nothing visible, call desk_task for it with visible: false. Then call desk_finish again.`;
    };

    const app = express();
    app.disable("x-powered-by");
    app.use(
      "/api",
      apiRouter({
        repo,
        view,
        actions,
        hub,
        permissions,
        permissionMode: config.permissionMode,
        engineReady: () => engine.ready,
        backup: () => backup(engine),
        hosted,
        claude,
        alerts,
        letEdit: (id, fileId) => claims.letEdit(id, fileId), // --- claims ---
        version: () => ({ engineCommit: pin.commit.slice(0, 12), surface: pin.surface, watcher: watcher?.lastError ? `failing: ${watcher.lastError}` : "ok" }),
      }),
    );
    app.use("/hooks", hooksRouter({ repo, live, actions, permissions, onChange: notify, missingAfterShot: shots ? missingAfterShot : undefined, claims, log }));
    app.use("/mcp", mcpRouter(tools, log));

    const port = opts.port ?? SERVER_PORT;
    server = await new Promise((resolve, reject) => {
      const s = app.listen(port, SERVER_HOST, () => resolve(s));
      s.on("error", reject);
    });
    // Hooks wait on the person for permission prompts; keep sockets open.
    server!.requestTimeout = 0;
    server!.headersTimeout = 0;
    // --- claims --- Read who holds what, and give back files of sessions that are done, before the watcher runs.
    void claims.recover();
    if (opts.watch !== false) {
      watcher = new SessionWatcher(claude, repo, live, actions, config.pollMs, log);
      watcher.onEnded = (id, why) => void claims.releaseAll(id, why); // --- claims ---
      watcher.start();
    }
    // Find the session hosts that kept running while the desk was down.
    for (const s of await repo.listSessions()) {
      if (s.runtime !== "host" || s.lifecycle === "closed" || s.sample) continue;
      hosted.setCwd(s.id, s.cwd);
      const found = await hosted.driver.attach(s.id).catch(() => false);
      if (!found)
        live.update(s.id, (l) => {
          l.host = { state: "exited" };
          // Its turn was over or it closed: a message starts it again with --resume.
          l.cli = { state: s.finishedAt ? "done" : "stopped", seenAt: Date.now() };
          l.stateAt ??= s.updatedAt;
        });
    }
    await alerts.seed().catch((e) => log(`alerts: ${e.message}`));
    log(`desk server on http://${SERVER_HOST}:${port} (engine ${pin.commit.slice(0, 12)}, ${pin.surface} surface)`);
    return { server: server!, repo, view, actions, live, hub, tools, permissions, claims, hosted, alerts, shutdown, port };
  } catch (e) {
    await shutdown();
    throw e;
  }
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop()!);
// One failed background task must not take the desk down: log it instead of exiting.
process.on("unhandledRejection", (e: any) => log(`unhandled: ${e?.stack ?? e}`));

// Local secrets such as OPENAI_API_KEY for voice mode. Only when run as the desk, never in tests.
// Read before the server starts; voice settings are read per request, so they apply as written.
if (isMain && existsSync(join(ROOT, ".env.local"))) process.loadEnvFile(join(ROOT, ".env.local"));

if (isMain && !process.env.DESK_NO_AUTOSTART) {
  startDeskServer()
    .then(async (d) => {
      const claudeVersion = await new RealClaude().version();
      log(claudeVersion ? `Claude Code ${claudeVersion}` : "Claude Code not found on PATH: sessions cannot start");
      let stopping = false;
      const stop = async () => {
        if (stopping) return;
        stopping = true;
        log("stopping");
        await d.shutdown();
        process.exit(0);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    })
    .catch((e) => {
      if (e instanceof LockError) console.error(e.message);
      else if (e?.code === "EADDRINUSE") console.error(`Port ${SERVER_PORT} is in use. Is another desk server running?`);
      else console.error("desk server failed to start:", e);
      process.exit(1);
    });
}
