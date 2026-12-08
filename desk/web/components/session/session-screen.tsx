"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronRight, FileText, LayoutGrid, Maximize2, Mic, Play, SquareTerminal, X } from "lucide-react";
import type { ItemDTO, SessionPageDTO, ShotPairDTO } from "@server/types";
import { api, useDeskMutation, useSession } from "@/lib/api";
import { ago, placeLabel, plural, useNow } from "@/lib/format";
import { useDesk } from "@/components/desk-shell";
import { HoverPanel } from "@/components/hover-panel";
import { dotKind, OutlineButton, PairThumb, QuietLink, StatusDot } from "@/components/desk-ui";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { LeftPanel } from "@/components/session/left-panels";
import { BeforeAfterDialog } from "@/components/session/before-after-dialog";
import { ModeMenu } from "@/components/session/mode-menu";
import { ConsoleView } from "@/components/session/console-view";
import { SoundToggle } from "@/components/sound-toggle";
import { cn } from "@/lib/utils";

type DialogKind = "goal" | "changes" | null;

export function SessionScreen({ id }: { id: string }) {
  const { data: page, error, isLoading } = useSession(id);
  const desk = useDesk();
  const router = useRouter();
  const now = useNow();
  const [dlg, setDlg] = React.useState<DialogKind>(null);
  const [ba, setBa] = React.useState<string | null>(null);
  // Overview (the session page) or Console (the conversation, as a terminal shows it). Kept in the URL.
  const [view, setViewState] = React.useState<"overview" | "console">("overview");
  React.useEffect(() => {
    if (new URLSearchParams(window.location.search).get("view") === "console") setViewState("console");
  }, []);
  const setView = (v: "overview" | "console") => {
    setViewState(v);
    const url = new URL(window.location.href);
    if (v === "console") url.searchParams.set("view", "console");
    else url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
  };

  const stop = useDeskMutation(() => api.stop(id), {
    onSuccess: () => toast(page?.card.runtime === "host" ? "Stopped, as Esc does. Send it a message to carry on." : "Session stopped. Send it a message to resume it."),
    onError: (e) => toast.error(e.message),
  });

  if (error) {
    return (
      <Frame onContext={() => desk.openContext()}>
        <div className="p-10">
          <p className="text-sm text-desk-mid">{(error as any).status === 404 ? "No such session." : `Cannot load this session: ${(error as Error).message}`}</p>
          <Link href="/" className="mt-2 inline-block text-sm underline underline-offset-[3px]">
            Back to sessions
          </Link>
        </div>
      </Frame>
    );
  }
  if (isLoading || !page) {
    return (
      <Frame onContext={() => desk.openContext()}>
        <div className="p-10 text-sm text-desk-quiet">Loading…</div>
      </Frame>
    );
  }

  const c = page.card;
  const others = page.needsYou.filter((x) => x !== c.id);
  const mine = page.needsYou.indexOf(c.id);
  const nextId = mine >= 0 ? page.needsYou[(mine + 1) % page.needsYou.length] : others[0];
  const needsLabel =
    mine >= 0 ? `${mine + 1} of ${page.needsYou.length} need you` : others.length ? `${plural(others.length, "other")} need${others.length === 1 ? "s" : ""} you` : "";
  const checksMet = page.goal?.checks.filter((x) => x.met).length ?? 0;
  const captured = page.shots.filter((s) => s.after || s.sample?.after).length;
  const working = c.state === "working" || c.state === "starting";
  const openCode = async () => {
    let cmd = page.attachCommand;
    if (!cmd) return toast("This session has no Claude Code session to open.");
    if (c.runtime === "host" && page.terminal?.live) {
      // Two processes must never share one conversation: the desk lets go first.
      if (page.terminal.state === "running") return toast("It is working. Press Stop first, then open it in Claude Code.");
      try {
        cmd = (await api.end(id)).command;
      } catch (e: any) {
        return toast.error(e.message);
      }
    }
    void navigator.clipboard?.writeText(cmd).catch(() => {});
    toast(`Copied: ${cmd}. Paste it in a terminal to open this session in Claude Code.`);
  };
  const hasConsole = !!page.terminal;
  const showConsole = hasConsole && view === "console";

  return (
    <Frame onContext={() => desk.openContext({ scope: "session", id: c.id, label: c.title, projectId: c.project.id })}>
      <header className="flex-none px-10 pt-6 [@media(max-height:860px)]:pt-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px] text-desk-quiet">
              <Link href="/" className="text-desk-quiet underline-offset-[3px] hover:underline">
                Sessions
              </Link>{" "}
              / {c.project.name} · {placeLabel(c.place)}
            </div>
            <h1 className="mt-1 mb-0 text-[22px] font-semibold tracking-[-0.01em]">{c.title}</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasConsole && (
              <div role="tablist" aria-label="Session view" className="mr-1 flex h-9 items-center rounded-lg bg-desk-fill p-0.5">
                {(["overview", "console"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="tab"
                    aria-selected={view === v}
                    onClick={() => setView(v)}
                    className={cn("h-8 cursor-pointer rounded-md px-3 text-[13px] font-medium", view === v ? "bg-white shadow-sm" : "text-desk-mid hover:text-foreground")}
                  >
                    {v === "overview" ? "Overview" : "Console"}
                  </button>
                ))}
              </div>
            )}
            {needsLabel && <span className="text-[13px] text-desk-quiet">{needsLabel}</span>}
            {nextId && nextId !== c.id && (
              <Link
                href={`/s/${nextId}`}
                aria-label="Next session that needs you"
                className="flex size-9 items-center justify-center rounded-lg border border-border hover:bg-desk-fill"
              >
                <ChevronRight className="size-4" />
              </Link>
            )}
            {/* The Console has its own mode chip (and Shift+Tab) by the composer. */}
            {!showConsole && <ModeMenu card={c} />}
            {working && (
              <OutlineButton onClick={() => stop.mutate(undefined)} disabled={stop.isPending}>
                Stop
              </OutlineButton>
            )}
            {c.cloudUrl ? (
              <a href={c.cloudUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-lg border border-border px-3.5 text-sm font-medium hover:bg-desk-fill">
                Open on claude.ai
              </a>
            ) : (
              <OutlineButton onClick={() => void openCode()}>Open in Claude Code</OutlineButton>
            )}
          </div>
        </div>
        <p className="mt-2 mb-0 max-w-[110ch] text-[15px] leading-normal text-desk-ink">
          <span className="mr-2 text-desk-quiet">Goal</span>
          {page.goal?.sentence ?? <span className="text-desk-quiet">The session has not shared its plan yet.</span>}
          {page.goal && (
            <QuietLink className="ml-1.5" onClick={() => setDlg("goal")}>
              {checksMet} of {page.goal.checks.length} checks met
            </QuietLink>
          )}
          <QuietLink className="ml-3" onClick={() => desk.openContext({ scope: "session", id: c.id, label: c.title, projectId: c.project.id })}>
            Reads {plural(page.notes.length, "note")}
          </QuietLink>
        </p>
      </header>

      {showConsole ? (
        <div className="mt-4 flex min-h-0 flex-1 flex-col border-t border-border">
          <ConsoleView page={page} />
        </div>
      ) : (
      <div className="desk-scroll flex min-h-0 flex-1 items-start gap-14 overflow-auto px-10 pt-9 pb-8 max-[860px]:flex-col [@media(max-height:860px)]:pt-6 [@media(max-height:860px)]:pb-5">
        <div className="flex min-w-0 flex-[0_1_580px] flex-col max-[860px]:w-full">
          <LeftPanel page={page} now={now} onOpenChanges={() => setDlg("changes")} />
        </div>
        <div className="ml-auto flex max-w-[660px] min-w-0 flex-1 flex-col gap-[26px] max-[860px]:ml-0 max-[860px]:w-full [@media(max-height:860px)]:gap-4">
          <section aria-labelledby="h-log">
            <div className="flex items-baseline justify-between gap-3 px-1.5 pb-2">
              <h2 id="h-log" className="m-0 text-[13px] font-medium text-desk-quiet">
                Changes
              </h2>
              <QuietLink onClick={() => setDlg("changes")}>
                {plural(page.filesChanged, "file")} changed{page.testsPass === true ? ", tests pass" : page.testsPass === false ? ", tests fail" : ""}
              </QuietLink>
            </div>
            <ul className="m-0 list-none p-0">
              {page.changes.map((r) => (
                <ChangeRow key={r.id} item={r} />
              ))}
              {page.changes.length === 0 && <li className="border-t border-desk-line px-1.5 py-2 text-sm text-desk-quiet">No plan yet. It appears when the session calls desk_begin.</li>}
            </ul>
            {page.found.length > 0 && (
              <>
                <div className="px-1.5 pt-3.5 pb-1.5 text-xs font-medium text-desk-quiet">Found along the way, not asked for</div>
                <ul className="m-0 list-none p-0">
                  {page.found.map((r) => (
                    <StartableRow key={r.id} item={r} onSeeChange={() => setDlg("changes")} />
                  ))}
                </ul>
              </>
            )}
            {page.suggested.length > 0 && (
              <>
                <div className="px-1.5 pt-3.5 pb-1.5 text-xs font-medium text-desk-quiet">Suggested next</div>
                <ul className="m-0 list-none p-0">
                  {page.suggested.map((r) => (
                    <StartableRow key={r.id} item={r} onSeeChange={() => setDlg("changes")} />
                  ))}
                </ul>
              </>
            )}
          </section>
          <FilesSection page={page} />
          <BeforeAfterCard shots={page.shots} captured={captured} onOpen={(pid) => setBa(pid)} />
        </div>
      </div>
      )}

      <GoalDialog page={page} open={dlg === "goal"} onOpenChange={(v) => setDlg(v ? "goal" : null)} />
      <ChangesDialog page={page} open={dlg === "changes"} onOpenChange={(v) => setDlg(v ? "changes" : null)} onOpenCode={openCode} />
      <BeforeAfterDialog
        page={page}
        pairId={ba}
        onOpenChange={(v) => !v && setBa(null)}
        onAskChange={() => {
          setBa(null);
          if (c.state === "finished") {
            document.getElementById("session-steer")?.focus();
          } else {
            router.push(`/s/${c.id}`);
            setTimeout(() => document.getElementById("session-steer")?.focus(), 50);
          }
        }}
      />
    </Frame>
  );
}

// ---------------------------------------------------------------- frame and rail

function Frame({ children, onContext }: { children: React.ReactNode; onContext: () => void }) {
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
        <button type="button" onClick={onContext} aria-label="Context notes" className="flex size-9 cursor-pointer items-center justify-center rounded-lg hover:bg-desk-pressed">
          <FileText className="size-[18px]" />
        </button>
        <Link href="/claude" aria-label="Claude Code: MCP servers, plugins, skills" className="flex size-9 items-center justify-center rounded-lg hover:bg-desk-pressed">
          <SquareTerminal className="size-[18px]" />
        </Link>
        <div className="mt-auto">
          <SoundToggle compact />
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}

// ---------------------------------------------------------------- rows

function ChangeRow({ item }: { item: ItemDTO }) {
  const k = dotKind(item.status);
  const strong = k === "wait" || k === "run";
  return (
    <li className="border-t border-desk-line">
      <div className="flex items-start gap-2.5 px-1.5 py-1.5 text-sm">
        <RowDot kind={k} />
        <TitleAndNote title={item.title} note={item.note} strong={strong} noteClass={k === "wait" ? "text-needs-ink" : undefined} />
      </div>
    </li>
  );
}

/** The dot, centred on the title's first line. */
function RowDot({ kind }: { kind: ReturnType<typeof dotKind> }) {
  return (
    <span className="flex h-5 flex-none items-center">
      <StatusDot kind={kind} />
    </span>
  );
}

/**
 * A row's title and note. The title keeps a readable width; a note that does not
 * fit beside it moves under it, up to two lines (the full note on hover).
 */
function TitleAndNote({ title, note, strong, noteClass }: { title: string; note?: string; strong?: boolean; noteClass?: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <span className={cn("min-w-0 flex-[1_1_14rem] leading-5 [overflow-wrap:anywhere]", strong && "font-semibold")}>{title}</span>
      {note && (
        <span title={note} className={cn("line-clamp-2 max-w-full min-w-0 flex-[0_1_auto] text-[13px] leading-[18px] [overflow-wrap:anywhere]", noteClass ?? "text-desk-quiet")}>
          {note}
        </span>
      )}
    </span>
  );
}

function StartableRow({ item, onSeeChange }: { item: ItemDTO; onSeeChange: () => void }) {
  const [open, setOpen] = React.useState(false);
  const router = useRouter();
  const startable = (item.status === "parked" || item.status === "todo") && !item.startedSessionId;
  const start = useDeskMutation((where: string) => api.startItem(item.id, where), {
    onSuccess: (out, where) => {
      setOpen(false);
      const w = { here: "here, after the current task", worktree: "in a new worktree", cloud: "in the cloud" }[where] ?? where;
      toast(`Started ${w}: ${item.title}`);
      if (out.sessionId && where !== "here" && !out.sample) router.push(`/s/${out.sessionId}`);
    },
    onError: (e) => toast.error(e.message),
  });
  const k = dotKind(item.status);
  const fixed = item.status === "fixed";
  return (
    <li className="relative border-t border-desk-line">
      <HoverPanel
        open={open}
        onOpenChange={setOpen}
        side="bottom"
        align="end"
        label={item.title}
        className="w-[430px] max-w-[calc(100vw-32px)] p-4"
        trigger={
          <button
            type="button"
            className={cn(
              "flex w-full cursor-pointer items-start gap-2.5 rounded-md px-1.5 py-1.5 text-left text-sm hover:bg-desk-fill",
              open && "bg-desk-fill",
            )}
          >
            <RowDot kind={k} />
            <TitleAndNote title={item.title} note={item.note} />
            {startable && (
              <span className="inline-flex h-5 flex-none items-center gap-[5px] text-[13px] font-medium">
                <Play className="size-[11px] fill-current" aria-hidden="true" />
                Start
              </span>
            )}
            {item.startedSessionId && <span className="flex h-5 flex-none items-center text-[13px] text-desk-quiet">Started</span>}
          </button>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[15px] leading-[1.3] font-semibold">{item.title}</div>
              <div className="mt-0.5 text-xs text-desk-quiet">{item.originLine}</div>
            </div>
            <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="flex size-[26px] flex-none cursor-pointer items-center justify-center rounded-md hover:bg-desk-fill">
              <X className="size-3.5 text-desk-quiet" />
            </button>
          </div>
          <div className="grid grid-cols-[78px_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 text-[13px] leading-normal">
            {fixed ? (
              <>
                <span className="text-desk-quiet">Found</span>
                <span>{item.found ?? "—"}</span>
                <span className="text-desk-quiet">Did</span>
                <span>{item.did ?? "—"}</span>
              </>
            ) : (
              <>
                <span className="text-desk-quiet">Goal</span>
                <span>{item.goal ?? "—"}</span>
                <span className="text-desk-quiet">Description</span>
                <span>{item.description ?? "—"}</span>
              </>
            )}
          </div>
          {startable && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <OutlineButton className="h-8 px-3 text-[13px]" disabled={start.isPending} onClick={() => start.mutate("here")}>
                Start here
              </OutlineButton>
              <button
                type="button"
                disabled={start.isPending}
                onClick={() => start.mutate("worktree")}
                className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-[#171717] bg-[#171717] px-3 text-[13px] font-medium text-[#fafafa] hover:bg-[#262626] disabled:opacity-60"
              >
                Start in new worktree
              </button>
              <OutlineButton className="h-8 px-3 text-[13px]" disabled={start.isPending} onClick={() => start.mutate("cloud")}>
                Start in cloud
              </OutlineButton>
            </div>
          )}
          {fixed && (
            <div>
              <OutlineButton
                className="h-8 px-3 text-[13px]"
                onClick={() => {
                  setOpen(false);
                  onSeeChange();
                }}
              >
                See this change
              </OutlineButton>
            </div>
          )}
          {item.startedSessionId && (
            <div>
              <Link href={`/s/${item.startedSessionId}`} className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-[13px] font-medium hover:bg-desk-fill">
                Open its session
              </Link>
            </div>
          )}
        </div>
      </HoverPanel>
    </li>
  );
}

// ---------------------------------------------------------------- --- claims --- files

/** The files this session holds in Native, and the ones it waits for, with Let it edit. */
function FilesSection({ page }: { page: SessionPageDTO }) {
  const files = page.files;
  const letEdit = useDeskMutation((fileId: string) => api.letEdit(page.card.id, fileId), {
    onSuccess: (out) => toast(`Handed over ${out.path}. The session is told it can edit it.`),
    onError: (e) => toast.error(e.message),
  });
  if (!files || (!files.held.length && !files.clashes.length)) return null;
  return (
    <section aria-labelledby="h-files">
      <div className="flex items-baseline justify-between gap-3 px-1.5 pb-2">
        <h2 id="h-files" className="m-0 text-[13px] font-medium text-desk-quiet">
          Files
        </h2>
        <span className="text-[13px] text-desk-quiet">Claimed in Native while it edits them</span>
      </div>
      <ul className="m-0 list-none p-0">
        {files.clashes.map((c) => (
          <li key={c.fileId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-desk-line px-1.5 py-1.5 text-sm">
            <span className="min-w-0 flex-[1_1_14rem] leading-5 [overflow-wrap:anywhere]">
              Waiting for <span className="font-mono text-[13px]">{c.path}</span> ·{" "}
              {c.holderId ? (
                <Link href={`/s/${c.holderId}`} className="underline-offset-[3px] hover:underline">
                  {c.holderTitle}
                </Link>
              ) : (
                c.holderTitle
              )}{" "}
              is editing it
            </span>
            <OutlineButton className="h-8 px-3 text-[13px]" disabled={letEdit.isPending} onClick={() => letEdit.mutate(c.fileId)}>
              Let it edit
            </OutlineButton>
          </li>
        ))}
        {files.held.map((f) => (
          <li key={f.fileId} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-t border-desk-line px-1.5 py-1.5 text-sm">
            <span className="min-w-0 flex-[1_1_14rem] font-mono text-[13px] leading-5 [overflow-wrap:anywhere]">{f.path}</span>
            <span className="flex-none text-[13px] text-desk-quiet">Editing</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- before and after card

function BeforeAfterCard({ shots, captured, onOpen }: { shots: ShotPairDTO[]; captured: number; onOpen: (id: string) => void }) {
  if (!shots.length)
    return (
      <section aria-labelledby="h-ba" className="rounded-xl border border-border p-3.5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="h-ba" className="m-0 text-[13px] font-medium text-desk-quiet">
            Before and after
          </h2>
          <span className="text-[13px] text-desk-quiet">Nothing captured yet</span>
        </div>
      </section>
    );
  return (
    <section aria-labelledby="h-ba" className="overflow-hidden rounded-xl border border-border">
      <div className="px-3.5 pt-3.5">
        <div className="flex items-baseline justify-between gap-3 pb-3">
          <h2 id="h-ba" className="m-0 text-[13px] font-medium text-desk-quiet">
            Before and after
          </h2>
          <span className="text-[13px] text-desk-quiet">
            {captured} of {shots.length} captured
          </span>
        </div>
        <div className="grid grid-cols-2 gap-5 max-[860px]:grid-cols-1">
          {shots.slice(0, 2).map((p) => (
            <PairThumb key={p.id} pair={p} onOpen={() => onOpen(p.id)} />
          ))}
        </div>
      </div>
      <button
        type="button"
        onClick={() => onOpen(shots[0]!.id)}
        className="mt-3.5 flex h-[42px] w-full cursor-pointer items-center justify-center gap-2 border-t border-border bg-desk-subtle text-sm font-medium hover:bg-[#f0f0f0]"
      >
        <Maximize2 className="size-[15px]" aria-hidden="true" />
        {shots.length === 1 ? "See the before and after in detail" : shots.length === 2 ? "See both before and after in detail" : `See all ${shots.length} before and after in detail`}
      </button>
    </section>
  );
}

// ---------------------------------------------------------------- dialogs

function InfoDialog({
  open,
  onOpenChange,
  title,
  intro,
  children,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  intro: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="flex max-h-[calc(100dvh-48px)] w-[600px] max-w-[calc(100%-2rem)] flex-col gap-3.5 overflow-auto rounded-[14px] p-6 sm:max-w-[600px]">
        <div className="flex items-center justify-between gap-3">
          <DialogTitle className="m-0 text-lg font-semibold">{title}</DialogTitle>
          <DialogClose asChild>
            <OutlineButton className="h-8 px-2.5 text-[13px] font-normal">Close</OutlineButton>
          </DialogClose>
        </div>
        <div className="m-0 text-[15px] leading-[1.6] text-desk-ink">{intro}</div>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function Rows({ rows }: { rows: Array<{ name: string; note: string; key?: string }> }) {
  return (
    <ul className="m-0 flex list-none flex-col p-0 text-sm">
      {rows.map((r, i) => (
        <li key={r.key ?? i} className="flex min-h-[30px] flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-t border-desk-line py-[7px]">
          <span className="min-w-0 flex-[1_1_14rem] [overflow-wrap:anywhere]">{r.name}</span>
          <span className="max-w-full min-w-0 flex-[0_1_auto] text-[13px] text-desk-quiet [overflow-wrap:anywhere]">{r.note}</span>
        </li>
      ))}
    </ul>
  );
}

function GoalDialog({ page, open, onOpenChange }: { page: SessionPageDTO; open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <InfoDialog open={open} onOpenChange={onOpenChange} title="Goal" intro={<>{page.goal?.sentence}</>}>
      <p className="m-0 text-[13px] text-desk-quiet">It started from: “{page.card.title}”. Done when:</p>
      <Rows rows={(page.goal?.checks ?? []).map((c) => ({ name: c.text, note: c.met ? "Done" : "Open" }))} />
    </InfoDialog>
  );
}

function ChangesDialog({ page, open, onOpenChange, onOpenCode }: { page: SessionPageDTO; open: boolean; onOpenChange: (v: boolean) => void; onOpenCode: () => void }) {
  const all = [...page.changes, ...page.found];
  const intro = (
    <>
      {plural(page.filesChanged, "file")} changed{page.testsPass === true ? " and tests pass" : page.testsPass === false ? "; tests fail" : ""}.
      {page.finished?.prUrl ? (
        <>
          {" "}
          Pull request{" "}
          <a href={page.finished.prUrl} target="_blank" rel="noreferrer" className="underline underline-offset-[3px]">
            #{page.finished.prUrl.split("/").pop()}
          </a>{" "}
          is open.
        </>
      ) : null}{" "}
      Review line by line in Claude Code.
    </>
  );
  return (
    <InfoDialog open={open} onOpenChange={onOpenChange} title="Changes" intro={intro}>
      <Rows
        rows={all.map((i) => ({
          key: i.id,
          name: i.title,
          note:
            i.origin === "found"
              ? i.status === "fixed"
                ? `Found and fixed${i.files.length ? ` · ${plural(i.files.length, "file")}` : ""}`
                : "Found and parked"
              : i.status === "done"
                ? `Done${i.files.length ? ` · ${plural(i.files.length, "file")}` : ""}`
                : i.note,
        }))}
      />
      {all.some((i) => i.files.length) && (
        <details className="text-[13px] text-desk-quiet">
          <summary className="cursor-pointer">Files</summary>
          <ul className="mt-2 font-mono text-xs leading-[1.7] text-desk-body">
            {[...new Set(all.flatMap((i) => i.files))].map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </details>
      )}
      <div>
        <OutlineButton onClick={onOpenCode}>Open in Claude Code</OutlineButton>
      </div>
    </InfoDialog>
  );
}

export { ago };
