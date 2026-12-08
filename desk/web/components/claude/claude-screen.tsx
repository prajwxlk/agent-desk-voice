"use client";
/**
 * Claude Code itself: MCP servers, plugins and marketplaces, skills and
 * subagents, and the account. What `claude mcp`, `claude plugin`, `/login` and
 * `/plugin` do in a terminal. Changes apply to every session, as in a terminal.
 */
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileText, LayoutGrid, Mic, SquareTerminal } from "lucide-react";
import { api, useSessions, type McpServer, type Plugin, type SkillEntry } from "@/lib/api";
import { useDesk } from "@/components/desk-shell";
import { FilledButton, OutlineButton } from "@/components/desk-ui";
import { SoundToggle } from "@/components/sound-toggle";
import { cn } from "@/lib/utils";

type Tab = "mcp" | "plugins" | "skills" | "account";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "mcp", label: "MCP servers" },
  { id: "plugins", label: "Plugins" },
  { id: "skills", label: "Skills and agents" },
  { id: "account", label: "Account" },
];

const field = "h-9 min-w-0 rounded-lg border border-desk-input px-3 text-sm outline-none placeholder:text-desk-quiet focus-visible:border-desk-strong focus-visible:ring-[3px] focus-visible:ring-ring/40";
const small = "inline-flex h-7 cursor-pointer items-center rounded-md border border-border bg-white px-2 text-[12.5px] font-medium hover:bg-desk-fill disabled:opacity-60";

function Row({ children }: { children: React.ReactNode }) {
  return <li className="flex items-center justify-between gap-3 border-t border-desk-line px-1.5 py-2.5 text-sm">{children}</li>;
}

function Section({ title, hint, children, action }: { title: string; hint?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 px-1.5">
        <div>
          <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
          {hint && <p className="m-0 mt-0.5 text-[13px] text-desk-quiet">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function statusText(s: McpServer["status"]) {
  return s === "connected" ? "Connected" : s === "needs-auth" ? "Needs sign-in" : s === "failed" ? "Failed to connect" : "Unknown";
}

// ---------------------------------------------------------------- MCP

function McpTab({ projectId }: { projectId?: string }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["claude", "mcp", projectId ?? ""], queryFn: () => api.mcpList(projectId) });
  const [form, setForm] = React.useState({ name: "", transport: "http", target: "", scope: projectId ? "local" : "user", extra: "" });
  const [busy, setBusy] = React.useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["claude", "mcp"] });
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const pairs = form.extra
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const headers: Record<string, string> = {};
    const env: Record<string, string> = {};
    for (const p of pairs) {
      if (form.transport === "stdio") {
        const i = p.indexOf("=");
        if (i > 0) env[p.slice(0, i).trim()] = p.slice(i + 1).trim();
      } else {
        const i = p.indexOf(":");
        if (i > 0) headers[p.slice(0, i).trim()] = p.slice(i + 1).trim();
      }
    }
    setBusy(true);
    try {
      await api.mcpAdd({ name: form.name.trim(), transport: form.transport, target: form.target.trim(), scope: form.scope, projectId, headers, env });
      setForm((f) => ({ ...f, name: "", target: "", extra: "" }));
      await refresh();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_360px] gap-10 max-[1000px]:grid-cols-1">
      <Section title="Servers" hint="Every server Claude Code loads in this folder, checked now." action={<button type="button" className={small} onClick={() => void refresh()}>Check again</button>}>
        <ul className="m-0 list-none p-0">
          {list.isLoading && <li className="px-1.5 py-2 text-sm text-desk-quiet">Checking servers… (Claude Code connects to each one)</li>}
          {list.error && <li className="px-1.5 py-2 text-sm text-error-ink">{(list.error as Error).message}</li>}
          {list.data?.length === 0 && <li className="px-1.5 py-2 text-sm text-desk-quiet">No MCP servers yet. Add one on the right.</li>}
          {list.data?.map((s) => (
            <Row key={s.name}>
              <span className="min-w-0">
                <span className="block truncate font-medium">{s.name}</span>
                <span className="block truncate font-mono text-[12px] text-desk-quiet">{s.target}</span>
              </span>
              <span className="flex flex-none items-center gap-2">
                <span className={cn("text-[12.5px]", s.status === "connected" ? "text-desk-quiet" : s.status === "needs-auth" ? "text-needs-ink" : "text-error-ink")}>{statusText(s.status)}</span>
                {s.status === "needs-auth" && (
                  <button
                    type="button"
                    className={small}
                    onClick={() =>
                      api.mcpLogin(s.name, projectId).then(
                        () => toast(`Sign-in to ${s.name} opened in your browser. Finish it there.`),
                        (e) => toast.error(e.message),
                      )
                    }
                  >
                    Sign in
                  </button>
                )}
                {!s.name.startsWith("claude.ai ") && !s.name.startsWith("plugin:") && (
                  <button
                    type="button"
                    className={small}
                    onClick={() =>
                      api.mcpRemove(s.name, projectId).then(
                        () => {
                          toast(`Removed ${s.name}.`);
                          return refresh();
                        },
                        (e) => toast.error(e.message),
                      )
                    }
                  >
                    Remove
                  </button>
                )}
              </span>
            </Row>
          ))}
        </ul>
      </Section>
      <Section title="Add a server" hint="As claude mcp add does. New sessions load it; reload a running one from its Console.">
        <form onSubmit={add} className="flex flex-col gap-2.5 rounded-xl border border-border p-4">
          <label className="flex flex-col gap-1 text-[13px] font-medium">
            Name
            <input className={field} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="github" required />
          </label>
          <div role="radiogroup" aria-label="How it connects" className="grid grid-cols-3 gap-1.5">
            {[
              ["http", "HTTP"],
              ["sse", "SSE"],
              ["stdio", "Command"],
            ].map(([v, l]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={form.transport === v}
                onClick={() => setForm({ ...form, transport: v! })}
                className={cn("h-8 cursor-pointer rounded-lg border text-[13px] font-medium", form.transport === v ? "border-[#171717]" : "border-border text-desk-mid")}
              >
                {l}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-1 text-[13px] font-medium">
            {form.transport === "stdio" ? "Command" : "URL"}
            <input
              className={cn(field, "font-mono text-[13px]")}
              value={form.target}
              onChange={(e) => setForm({ ...form, target: e.target.value })}
              placeholder={form.transport === "stdio" ? "npx -y @modelcontextprotocol/server-filesystem ." : "https://example.com/mcp"}
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-[13px] font-medium">
            {form.transport === "stdio" ? "Environment, one KEY=value per line" : "Headers, one Name: value per line"}
            <textarea
              className={cn(field, "h-16 py-2 font-mono text-[12.5px]")}
              value={form.extra}
              onChange={(e) => setForm({ ...form, extra: e.target.value })}
              placeholder={form.transport === "stdio" ? "API_KEY=..." : "Authorization: Bearer ..."}
            />
          </label>
          <div role="radiogroup" aria-label="Who gets it" className="flex flex-col gap-1">
            {[
              ["local", "This project, only you", !projectId],
              ["project", "This project, everyone (.mcp.json)", !projectId],
              ["user", "All your projects", false],
            ].map(([v, l, disabled]) => (
              <label key={String(v)} className={cn("flex items-center gap-2 text-[13px]", disabled && "opacity-50")}>
                <input type="radio" name="scope" checked={form.scope === v} disabled={!!disabled} onChange={() => setForm({ ...form, scope: String(v) })} />
                {l}
              </label>
            ))}
          </div>
          <FilledButton type="submit" disabled={busy}>
            {busy ? "Adding…" : "Add server"}
          </FilledButton>
        </form>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------- plugins

function PluginsTab() {
  const qc = useQueryClient();
  const installed = useQuery({ queryKey: ["claude", "plugins"], queryFn: api.plugins });
  const markets = useQuery({ queryKey: ["claude", "marketplaces"], queryFn: api.marketplaces });
  const [browse, setBrowse] = React.useState(false);
  const available = useQuery({ queryKey: ["claude", "available"], queryFn: api.pluginsAvailable, enabled: browse });
  const [id, setId] = React.useState("");
  const [source, setSource] = React.useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["claude"] });
  const act = (action: "install" | "uninstall" | "enable" | "disable" | "update", pid: string) =>
    api.pluginAction(action, pid).then(
      () => refresh(),
      (e) => toast.error(e.message),
    );
  const installedIds = new Set((installed.data ?? []).map((p) => p.id));
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_360px] gap-10 max-[1000px]:grid-cols-1">
      <div className="flex flex-col gap-8">
        <Section title="Installed" hint="As claude plugin list shows. Running sessions reload plugins after a change.">
          <ul className="m-0 list-none p-0">
            {installed.isLoading && <li className="px-1.5 py-2 text-sm text-desk-quiet">Loading…</li>}
            {installed.data?.length === 0 && <li className="px-1.5 py-2 text-sm text-desk-quiet">No plugins installed.</li>}
            {installed.data?.map((p: Plugin) => (
              <Row key={p.id}>
                <span className="min-w-0">
                  <span className="block truncate font-medium">{p.id}</span>
                  <span className="block truncate text-[12px] text-desk-quiet">
                    {[p.version && `v${p.version}`, p.scope, p.enabled === false && "disabled", p.errors?.[0]].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <span className="flex flex-none gap-1.5">
                  <button type="button" className={small} onClick={() => act(p.enabled === false ? "enable" : "disable", p.id)}>
                    {p.enabled === false ? "Enable" : "Disable"}
                  </button>
                  <button type="button" className={small} onClick={() => act("update", p.id)}>
                    Update
                  </button>
                  <button type="button" className={small} onClick={() => act("uninstall", p.id)}>
                    Uninstall
                  </button>
                </span>
              </Row>
            ))}
          </ul>
        </Section>
        <Section
          title="Available"
          hint="Plugins in your marketplaces."
          action={
            !browse ? (
              <button type="button" className={small} onClick={() => setBrowse(true)}>
                Show
              </button>
            ) : undefined
          }
        >
          {browse && (
            <ul className="m-0 max-h-80 list-none overflow-y-auto p-0">
              {available.isLoading && <li className="px-1.5 py-2 text-sm text-desk-quiet">Loading…</li>}
              {available.error && <li className="px-1.5 py-2 text-sm text-error-ink">{(available.error as Error).message}</li>}
              {available.data?.map((p: any) => {
                const pid = p.pluginId ?? p.id ?? `${p.name}@${p.marketplaceName ?? p.marketplace}`;
                return (
                  <Row key={pid}>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{pid}</span>
                      {p.description && <span className="block truncate text-[12px] text-desk-quiet">{p.description}</span>}
                    </span>
                    <button type="button" className={small} disabled={installedIds.has(pid)} onClick={() => act("install", pid)}>
                      {installedIds.has(pid) ? "Installed" : "Install"}
                    </button>
                  </Row>
                );
              })}
            </ul>
          )}
        </Section>
      </div>
      <div className="flex flex-col gap-8">
        <Section title="Install a plugin" hint="name@marketplace, as claude plugin install takes it.">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (id.trim()) void act("install", id.trim()).then(() => setId(""));
            }}
          >
            <input className={cn(field, "flex-1")} value={id} onChange={(e) => setId(e.target.value)} placeholder="plugin@marketplace" aria-label="Plugin to install" />
            <OutlineButton type="submit">Install</OutlineButton>
          </form>
        </Section>
        <Section title="Marketplaces">
          <ul className="m-0 list-none p-0">
            {markets.data?.map((m) => (
              <Row key={m.name}>
                <span className="min-w-0">
                  <span className="block truncate font-medium">{m.name}</span>
                  <span className="block truncate text-[12px] text-desk-quiet">{m.repo ?? m.path ?? m.source}</span>
                </span>
                <button
                  type="button"
                  className={small}
                  onClick={() =>
                    api.marketplaceRemove(m.name).then(
                      () => refresh(),
                      (e) => toast.error(e.message),
                    )
                  }
                >
                  Remove
                </button>
              </Row>
            ))}
          </ul>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (source.trim())
                void api.marketplaceAdd(source.trim()).then(
                  () => {
                    setSource("");
                    return refresh();
                  },
                  (err) => toast.error(err.message),
                );
            }}
          >
            <input className={cn(field, "flex-1")} value={source} onChange={(e) => setSource(e.target.value)} placeholder="owner/repo, a git URL or a folder" aria-label="Marketplace to add" />
            <OutlineButton type="submit">Add</OutlineButton>
          </form>
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- skills

function SkillsTab({ projectId }: { projectId?: string }) {
  const q = useQuery({ queryKey: ["claude", "skills", projectId ?? ""], queryFn: () => api.skills(projectId) });
  const groups: Array<[SkillEntry["kind"], string, string]> = [
    ["skill", "Skills", "Run one with /name in a session's Console, or let Claude pick it."],
    ["command", "Commands", "Run with /name in a session's Console."],
    ["agent", "Subagents", "Claude hands work to these on its own, or when you ask."],
  ];
  return (
    <div className="grid grid-cols-3 gap-8 max-[1100px]:grid-cols-1">
      {groups.map(([kind, title, hint]) => {
        const items = (q.data ?? []).filter((s) => s.kind === kind);
        return (
          <Section key={kind} title={`${title} (${items.length})`} hint={hint}>
            <ul className="m-0 list-none p-0">
              {q.isLoading && <li className="px-1.5 py-2 text-sm text-desk-quiet">Loading…</li>}
              {!q.isLoading && items.length === 0 && <li className="px-1.5 py-2 text-sm text-desk-quiet">None.</li>}
              {items.map((s) => (
                <li key={s.path} className="border-t border-desk-line px-1.5 py-2 text-sm">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-mono text-[13px]">{kind === "agent" ? s.name : `/${s.name}`}</span>
                    <span className="flex-none text-[11.5px] text-desk-quiet">{s.from}</span>
                  </div>
                  {s.description && <p className="m-0 mt-0.5 line-clamp-2 text-[12.5px] text-desk-quiet">{s.description}</p>}
                </li>
              ))}
            </ul>
          </Section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- account

function AccountTab() {
  const q = useQuery({ queryKey: ["claude", "overview"], queryFn: api.claudeOverview });
  const o = q.data;
  const rows: Array<[string, React.ReactNode]> = o
    ? [
        ["Signed in", o.auth.loggedIn ? `Yes${o.auth.email ? `, as ${o.auth.email}` : ""}` : "No"],
        ["Organisation", o.auth.org ?? "none"],
        ["Plan", o.auth.plan ?? o.auth.method ?? "unknown"],
        ["Claude Code in your terminal", o.version ?? "not found on PATH"],
        ["Claude Code for desk sessions", o.sessionBin === "custom" ? "the one set in DESK_SESSION_CLAUDE_BIN" : `${o.bundledVersion ?? "?"}, bundled with the Agent SDK`],
      ]
    : [];
  return (
    <div className="max-w-[640px]">
      <Section title="Account" hint="Desk sessions use the same sign-in as Claude Code in your terminal.">
        {q.isLoading && <p className="m-0 px-1.5 text-sm text-desk-quiet">Loading…</p>}
        <dl className="m-0 grid grid-cols-[230px_1fr] gap-x-4 gap-y-2 px-1.5 text-[14px]">
          {rows.map(([k, v]) => (
            <React.Fragment key={k}>
              <dt className="text-desk-quiet">{k}</dt>
              <dd className="m-0">{v}</dd>
            </React.Fragment>
          ))}
        </dl>
        <div className="px-1.5 pt-2">
          <OutlineButton onClick={() => api.login().then(() => toast("Sign-in opened in your browser. Finish it there."), (e) => toast.error(e.message))}>
            {o?.auth.loggedIn ? "Sign in again" : "Sign in"}
          </OutlineButton>
        </div>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------- screen

export function ClaudeScreen() {
  const desk = useDesk();
  const [tab, setTabState] = React.useState<Tab>("mcp");
  const sessions = useSessions();
  const projects = (sessions.data?.projects ?? []).filter((p) => !/\(sample\)$/.test(p.path));
  const [projectId, setProjectId] = React.useState<string>("");
  React.useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab") as Tab | null;
    if (t && TABS.some((x) => x.id === t)) setTabState(t);
  }, []);
  const setTab = (t: Tab) => {
    setTabState(t);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", t);
    window.history.replaceState(null, "", url);
  };
  return (
    <div className="relative flex h-dvh min-h-[600px] overflow-hidden bg-white text-foreground max-[860px]:h-auto max-[860px]:overflow-visible">
      <aside className="flex w-14 flex-none flex-col items-center gap-1.5 border-r border-border bg-desk-subtle py-3.5">
        <span aria-hidden="true" className="mb-2.5 size-6 rounded-md bg-[#171717]" />
        <Link href="/" aria-label="All sessions" className="flex size-9 items-center justify-center rounded-lg hover:bg-desk-pressed">
          <LayoutGrid className="size-[18px]" />
        </Link>
        <Link href="/voice" aria-label="Voice" className="flex size-9 items-center justify-center rounded-lg hover:bg-desk-pressed">
          <Mic className="size-[18px]" />
        </Link>
        <button type="button" onClick={() => desk.openContext()} aria-label="Context notes" className="flex size-9 cursor-pointer items-center justify-center rounded-lg hover:bg-desk-pressed">
          <FileText className="size-[18px]" />
        </button>
        <span aria-current="page" className="flex size-9 items-center justify-center rounded-lg bg-desk-pressed">
          <SquareTerminal className="size-[18px]" />
        </span>
        <div className="mt-auto">
          <SoundToggle compact />
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex-none px-10 pt-6 max-[860px]:px-4">
          <div className="text-[13px] text-desk-quiet">
            <Link href="/" className="text-desk-quiet underline-offset-[3px] hover:underline">
              Sessions
            </Link>{" "}
            / Claude Code
          </div>
          <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="m-0 text-[22px] font-semibold tracking-[-0.01em]">Claude Code</h1>
              <p className="m-0 mt-1 text-[15px] text-desk-body">MCP servers, plugins, skills and your sign-in: what claude mcp, claude plugin and /login do in a terminal.</p>
            </div>
            {/* Kept in place on every tab (hidden where it does not apply) so the tabs below never jump. */}
            {(
              <label aria-hidden={!(tab === "mcp" || tab === "skills")} className={cn("flex items-center gap-2 text-[13px] text-desk-quiet", !(tab === "mcp" || tab === "skills") && "invisible")}>
                Folder
                <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={cn(field, "h-8 pr-2 text-[13px] text-foreground")}>
                  <option value="">The desk itself (your user settings)</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div role="tablist" aria-label="Claude Code" className="mt-5 flex gap-1 border-b border-border">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={cn("-mb-px h-9 cursor-pointer border-b-2 px-3 text-sm font-medium", tab === t.id ? "border-[#171717] text-foreground" : "border-transparent text-desk-mid hover:text-foreground")}
              >
                {t.label}
              </button>
            ))}
          </div>
        </header>
        <div className="desk-scroll min-h-0 flex-1 overflow-y-auto px-10 py-6 max-[860px]:px-4">
          {tab === "mcp" && <McpTab key={projectId} projectId={projectId || undefined} />}
          {tab === "plugins" && <PluginsTab />}
          {tab === "skills" && <SkillsTab projectId={projectId || undefined} />}
          {tab === "account" && <AccountTab />}
        </div>
      </main>
    </div>
  );
}
