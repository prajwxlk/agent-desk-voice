/**
 * The demo scripts (desk/demo, `npm run desk:demo`), played against a stand-in for the
 * fake Claude Code: which script a prompt picks, and how answers, permission prompts,
 * a stop and later messages move it on.
 */
import { afterEach, describe, expect, it } from "vitest";

// Plain JavaScript shared with the fakes; typed loosely here.
const player: any = await import(new URL("../../demo/player.mjs", import.meta.url).href);

/** Records every move the script makes; desk tools answer as the desk would. */
function fakeIo(answers: { permission?: "allow" | "deny"; inAskResponse?: string } = {}) {
  const calls: Array<[string, any]> = [];
  let memo: Record<string, unknown> = {};
  const io = {
    say: (text: string) => calls.push(["say", text]),
    pause: async () => {},
    tool: async (name: string, input: any) => {
      calls.push([name, input]);
      return { out: name === "desk_ask" && answers.inAskResponse ? { message_from_person: answers.inAskResponse } : {}, isError: false };
    },
    read: async (f: string) => void calls.push(["Read", f]),
    grep: async (p: string) => void calls.push(["Grep", p]),
    bash: async (c: string) => void calls.push(["Bash", c]),
    edit: async (f: string) => void calls.push(["Edit", f]),
    write: async (f: string) => void calls.push(["Write", f]),
    permission: async (tool: string, input: any) => {
      calls.push(["permission", input.command]);
      return { behavior: answers.permission ?? "allow" };
    },
    memo: { get: () => memo, set: (p: Record<string, unknown>) => (memo = { ...memo, ...p }) },
    files: () => ["README.md", "src/Today.tsx", "src/Widget.tsx", "src/api.ts"],
  };
  const finish = () => calls.find(([n]) => n === "desk_finish")?.[1];
  return { io, calls, finish };
}
const scenario = (name: string) => player.SCENARIOS.find((s: any) => s.name === name);
const answered = (q: string, a: string) => `The person answered your question "${q}": ${a}\n\nCarry on from here.`;

afterEach(() => {
  delete process.env.FAKE_CLAUDE_DEFAULT;
});

describe("demo scripts", () => {
  it("picks a script by tag anywhere, by title only in demo mode, and a generic one for anything else in demo mode", () => {
    expect(player.pickDemo("Fix it. [demo:forecast]").name).toBe("forecast");
    expect(player.pickDemo("Add Apple Pay to checkout.")).toBeNull();
    expect(player.pickDemo("Write a README intro. [scenario:ask]")).toBeNull();
    process.env.FAKE_CLAUDE_DEFAULT = "demo";
    expect(player.pickDemo("Add Apple Pay to checkout. Use Stripe.").name).toBe("apple-pay");
    const g = player.pickDemo("Show the wind speed next to today's temperature", () => ["README.md", "src/Today.tsx", "src/api.ts"]);
    expect(g.name).toBe("generic");
    expect(g.files[0]).toBe("src/Today.tsx");
  });

  it("asks, then carries on with the option picked, even in other words", async () => {
    const s = scenario("apple-pay");
    const { io, calls, finish } = fakeIo();
    expect(await player.playFirstTurn(s, io)).toBe("asked");
    const ask = calls.find(([n]) => n === "desk_ask")![1];
    expect(ask).toMatchObject({ question: "Show Apple Pay above or below the card form?", recommended: "Above the card form" });
    expect(finish()).toBeUndefined();
    expect(await player.playFollowUp(s, answered(ask.question, "Put it below the card form"), io)).toBe("finished");
    expect(finish()).toMatchObject({ tests: "pass", pr_url: expect.stringMatching(/\/pull\/142$/) });
    expect(finish().summary).toMatch(/below the card form/);
  });

  it("an answer that comes back in the desk_ask response carries on in the same turn", async () => {
    const s = scenario("pricing-copy");
    const { io, finish } = fakeIo({ inAskResponse: answered("Which headline should the pricing page lead with?", "Simple pricing that grows with you") });
    expect(await player.playFirstTurn(s, io)).toBe("finished");
    expect(finish().summary).toMatch(/^New headline: "Simple pricing that grows with you"/);
  });

  it("a denied permission prompt drops that task and says so when it finishes", async () => {
    const { io, calls, finish } = fakeIo({ permission: "deny" });
    expect(await player.playFirstTurn(scenario("migration"), io)).toBe("finished");
    expect(calls.find(([n]) => n === "permission")![1]).toBe("npm run db:migrate");
    expect(calls.find(([n, a]) => n === "desk_task" && a.task === "Run the migration" && a.status !== "started")![1].status).toBe("dropped");
    expect(finish().summary).toMatch(/did not run it/);
  });

  it("stops on an error, carries on after a message, and acts on a later change request", async () => {
    const s = scenario("cdn-upgrade");
    const { io, calls, finish } = fakeIo();
    await expect(player.playFirstTurn(s, io)).rejects.toMatchObject({ demoStop: true, message: expect.stringMatching(/529 Overloaded/) });
    expect(await player.playFollowUp(s, "Carry on, please.", io)).toBe("finished");
    expect(finish().pr_url).toMatch(/\/pull\/32$/);
    calls.length = 0;
    await player.playFollowUp(s, "The person reviewed your work and asks for a change: Keep the old URLs working.\n\nMake the change, report it with the desk tools, then call desk_finish again.", io);
    expect(finish()).toMatchObject({ summary: "Made the change you asked for: Keep the old URLs working. Tests pass.", pr_url: expect.stringMatching(/\/pull\/32$/) });
  });
});
