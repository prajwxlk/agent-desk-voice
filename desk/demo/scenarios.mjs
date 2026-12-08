/**
 * What the fake sessions of `npm run desk:demo` do, step by step. desk/demo/player.mjs
 * plays them through the fake Claude Code (desk/server/test/fake-claude*.mjs), which
 * calls the real desk tools and posts real hooks, so the desk shows them as it would
 * show real sessions.
 *
 * A scenario is picked by a "[demo:<name>]" tag in the first prompt, or, in demo mode
 * (FAKE_CLAUDE_DEFAULT=demo), by a prompt that starts with its title. Any other prompt
 * in demo mode plays genericScenario().
 *
 * Steps (each takes a few seconds, see STEP_MS in player.mjs; DEMO_SPEED scales them):
 *   { say }                         text in the Console
 *   { begin: { goal, checks, tasks } }  desk_begin
 *   { start, doing, approach }      desk_task started
 *   { done, files?, note?, checks_met?, status? }  desk_task done (or status: "dropped")
 *   { read } { grep } { bash, desc } { edit, add? } { write, content }   tool calls (activity lines)
 *   { found } { suggest }           desk_found, desk_suggest
 *   { ask }                         desk_ask, then the turn ends; afterAnswer(answer) plays when answered
 *   { permission: { tool, input }, allowed: [...], denied: [...] }   a permission prompt
 *   { finish }                      desk_finish
 *   { fail }                        the turn ends with that error; afterMessage(text) plays on the next message
 *   { wait }                        seconds of thinking
 *
 * startAt is when the demo driver (desk/scripts/demo.mjs) starts it, in seconds at DEMO_SPEED=1.
 */

const PR = (repo, n) => `https://github.com/acme-demo/${repo}/pull/${n}`;

export const SCENARIOS = [
  {
    name: "apple-pay",
    project: "acme-store",
    startAt: 0,
    title: "Add Apple Pay to checkout",
    task: "Add Apple Pay to checkout. Use Stripe's Payment Request Button and keep the card form as the fallback.",
    steps: [
      { say: "I'll read how checkout talks to Stripe first, then add the Payment Request Button next to the card form." },
      {
        begin: {
          goal: "Shoppers on Safari and iPhone can pay with Apple Pay at checkout, and everyone else still has the card form.",
          checks: ["Apple Pay shows on Safari and iOS when a card is set up in Wallet", "The card form still works in every browser", "Checkout tests pass"],
          tasks: ["Add the Apple Pay button", "Confirm Apple Pay payments with Stripe", "Place the button on the checkout page", "Test checkout on Safari and Chrome"],
        },
      },
      { start: "Add the Apple Pay button", doing: "Adding the Apple Pay button", approach: "Uses Stripe's Payment Request Button, which only shows Apple Pay where the browser supports it." },
      { read: "src/checkout/CheckoutForm.tsx" },
      { read: "src/payments/stripe.ts" },
      { grep: "paymentRequest" },
      { wait: 4 },
      {
        write: "src/checkout/ApplePayButton.tsx",
        content: `import { PaymentRequestButtonElement, useStripe } from "@stripe/react-stripe-js";
import { useEffect, useState } from "react";

export function ApplePayButton({ amount, currency }: { amount: number; currency: string }) {
  const stripe = useStripe();
  const [request, setRequest] = useState<any>(null);
  useEffect(() => {
    if (!stripe) return;
    const pr = stripe.paymentRequest({ country: "US", currency, total: { label: "Acme Store", amount } });
    pr.canMakePayment().then((r) => r?.applePay && setRequest(pr));
  }, [stripe, amount, currency]);
  return request ? <PaymentRequestButtonElement options={{ paymentRequest: request }} /> : null;
}
`,
      },
      { bash: "npx tsc --noEmit", desc: "Type-check the new button" },
      { done: "Add the Apple Pay button", files: ["src/checkout/ApplePayButton.tsx"] },
      { start: "Confirm Apple Pay payments with Stripe", doing: "Confirming Apple Pay payments with Stripe", approach: "Reuses the existing PaymentIntent, so receipts and refunds work the same as for card payments." },
      { edit: "src/payments/stripe.ts", add: "\nexport async function confirmWalletPayment(clientSecret: string, paymentMethodId: string) {\n  return stripe.paymentIntents.confirm(clientSecret.split(\"_secret\")[0], { payment_method: paymentMethodId });\n}\n" },
      { bash: "npm test -- payments", desc: "Run the payment tests" },
      { done: "Confirm Apple Pay payments with Stripe", files: ["src/payments/stripe.ts"] },
      { start: "Place the button on the checkout page", doing: "Placing the Apple Pay button on the checkout page", approach: "Where it goes changes the layout on phones, so it asks you first." },
      { read: "src/checkout/checkout.css" },
      { wait: 3 },
      {
        ask: {
          question: "Show Apple Pay above or below the card form?",
          context: "About 6 in 10 Acme shoppers check out on an iPhone. Above the form is what most shops do, but it pushes the card fields further down on small phones.",
          options: [
            { title: "Above the card form", consequence: "iPhone shoppers see it first and pay in two taps. The card fields move down about 60 px." },
            { title: "Below the card form", consequence: "The page looks as it does today for card payers. Apple Pay is easy to miss on small phones." },
            { title: "Above, on Safari only", consequence: "Same as above where Apple Pay works; Chrome and Firefox shoppers see today's page unchanged." },
          ],
          recommended: "Above the card form",
          task: "Place the button on the checkout page",
        },
      },
    ],
    afterAnswer: ({ option, answer }) => {
      const where = option === "Below the card form" ? "below the card form" : option === "Above, on Safari only" ? "above the card form on Safari" : option ? "above the card form" : `as you asked (${answer})`;
      return [
        { say: `Going with ${where}.` },
        { start: "Place the button on the checkout page", doing: `Placing the Apple Pay button ${where}`, approach: "Adds an 'or pay with card' divider so the two options read as one choice." },
        { edit: "src/checkout/CheckoutForm.tsx", add: "\n// Apple Pay: <ApplePayButton amount={cart.total} currency={cart.currency} /> with an 'or pay with card' divider\n" },
        { edit: "src/checkout/checkout.css", add: ".wallet-divider { display: flex; align-items: center; gap: 12px; color: #737373; font-size: 13px; }\n" },
        { done: "Place the button on the checkout page", files: ["src/checkout/CheckoutForm.tsx", "src/checkout/checkout.css"] },
        { start: "Test checkout on Safari and Chrome", doing: "Testing checkout with and without Apple Pay", approach: "Runs the checkout tests with Apple Pay available, then with it missing, as in Chrome." },
        {
          write: "tests/applePay.test.ts",
          content: `import { describe, it, expect } from "vitest";

describe("Apple Pay", () => {
  it("shows the button when Apple Pay is available", async () => {
    expect(await renderCheckout({ applePay: true })).toContainButton("Apple Pay");
  });
  it("keeps the card form when it is not", async () => {
    expect(await renderCheckout({ applePay: false })).not.toContainButton("Apple Pay");
  });
});
`,
        },
        { bash: "npm test -- checkout", desc: "Run the checkout tests" },
        { done: "Test checkout on Safari and Chrome", files: ["tests/applePay.test.ts"], checks_met: [1, 2, 3] },
        {
          finish: {
            summary: `Added Apple Pay to checkout ${where}, using Stripe's Payment Request Button. It only shows where Apple Pay is set up; everyone else sees the card form as before. Payments reuse the existing PaymentIntent, so receipts and refunds are unchanged. 18 checkout tests pass, 4 of them new.`,
            tests: "pass",
            pr_url: PR("acme-store", 142),
            checks_met: [1, 2, 3],
          },
        },
      ];
    },
  },

  {
    name: "forecast",
    project: "weather-widget",
    startAt: 10,
    title: "Fix the 7-day forecast on small screens",
    task: "Fix the 7-day forecast on small screens. Below 400 px the days overflow and the temperatures wrap under the icons.",
    steps: [
      { say: "I'll reproduce it at 320 px first, then look at the forecast row's CSS." },
      {
        begin: {
          goal: "The 7-day forecast fits on phones down to 320 px wide, with each day's icon, high and low on one line.",
          checks: ["No sideways scrolling at 320 px", "Each day shows its icon, high and low on one line", "Forecast tests pass"],
          tasks: ["Find what overflows", "Make the forecast row fit small screens", "Add a test at 320 px"],
        },
      },
      { start: "Find what overflows", doing: "Finding what makes the forecast overflow", approach: "Checks the forecast row at 320, 375 and 400 px." },
      { read: "src/Forecast.tsx" },
      { read: "src/forecast.css" },
      { grep: "min-width" },
      { wait: 5 },
      { done: "Find what overflows", note: "Each day has a fixed min-width of 72 px" },
      { start: "Make the forecast row fit small screens", doing: "Making the forecast row fit on small screens", approach: "Turns the row into a 7-column grid that shrinks, and shortens weekday names under 360 px." },
      { edit: "src/forecast.css", add: ".forecast { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }\n.forecast-day { min-width: 0; }\n@media (max-width: 360px) { .weekday { font-size: 12px; } }\n" },
      { edit: "src/ForecastDay.tsx", add: "\n// Weekday names shorten to two letters under 360 px (Mo, Tu, We).\n" },
      {
        found: {
          title: "The hourly chart overflows at 320 px too",
          fixed: false,
          goal: "The hourly chart fits on small phones.",
          description: "src/HourlyChart.tsx gives the chart a fixed width of 480 px, so it scrolls sideways on phones. Not part of this task, so it is parked.",
          files: ["src/HourlyChart.tsx"],
        },
      },
      { bash: "npm run build", desc: "Build the widget" },
      { done: "Make the forecast row fit small screens", files: ["src/forecast.css", "src/ForecastDay.tsx"] },
      { start: "Add a test at 320 px", doing: "Adding a test at 320 px", approach: "Renders the forecast 320 px wide and checks nothing is wider than the screen." },
      {
        write: "tests/forecast-small.test.ts",
        content: `import { describe, it, expect } from "vitest";

describe("forecast on small screens", () => {
  it("fits in 320 px", () => {
    const el = renderForecast(sampleWeek, { width: 320 });
    expect(el.scrollWidth).toBeLessThanOrEqual(320);
  });
});
`,
      },
      { bash: "npm test", desc: "Run the tests" },
      { wait: 4 },
      { done: "Add a test at 320 px", files: ["tests/forecast-small.test.ts"], checks_met: [1, 2, 3] },
      {
        finish: {
          summary: "The 7-day forecast now fits on phones down to 320 px: the row is a 7-column grid that shrinks, and weekday names shorten to two letters under 360 px. Added a 320 px test; all 31 tests pass. The hourly chart overflows too; I parked that.",
          tests: "pass",
          pr_url: PR("weather-widget", 57),
          checks_met: [1, 2, 3],
        },
      },
    ],
  },

  {
    name: "migration",
    project: "acme-store",
    startAt: 20,
    title: "Run the database migration for order notes",
    task: "Run the database migration for order notes. Add a notes column to orders and show the note on the order page.",
    steps: [
      { say: "I'll add the column in the Prisma schema, write the migration, then run it." },
      {
        begin: {
          goal: "Orders can carry a note from the shopper, stored in the database and shown on the order page.",
          checks: ["Orders have a notes column that may be empty", "The migration ran on the local database", "The order page shows the note"],
          tasks: ["Write the order notes migration", "Run the migration", "Show the note on the order page"],
        },
      },
      { start: "Write the order notes migration", doing: "Writing the order notes migration", approach: "Adds a notes column that may be empty, so existing orders are untouched." },
      { read: "prisma/schema.prisma" },
      { edit: "prisma/schema.prisma", add: "\n// Order.notes: a note from the shopper, shown on the order page\n" },
      { write: "prisma/migrations/20261209_order_notes/migration.sql", content: 'ALTER TABLE "Order" ADD COLUMN "notes" TEXT;\n' },
      { done: "Write the order notes migration", files: ["prisma/schema.prisma", "prisma/migrations/20261209_order_notes/migration.sql"], checks_met: [1] },
      { start: "Run the migration", doing: "Running the migration on the local database", approach: "Runs npm run db:migrate, which applies pending Prisma migrations to DATABASE_URL." },
      {
        permission: { tool: "Bash", input: { command: "npm run db:migrate", description: "Apply the order notes migration to the local database" } },
        allowed: [
          { say: "Applied 1 migration: 20261209_order_notes. No existing rows changed." },
          { done: "Run the migration", checks_met: [2] },
        ],
        denied: [
          { say: "OK, I won't run it. The migration file is ready for when you want to apply it." },
          { done: "Run the migration", status: "dropped", note: "Not run: you denied it" },
        ],
      },
      { start: "Show the note on the order page", doing: "Showing the note on the order page", approach: "Shows the note under the delivery address, only when the order has one." },
      { read: "src/orders/OrderPage.tsx" },
      { edit: "src/orders/OrderPage.tsx", add: "\n// {order.notes && <p className=\"order-note\">Note: {order.notes}</p>} under the address\n" },
      { bash: "npm test -- orders", desc: "Run the order tests" },
      { done: "Show the note on the order page", files: ["src/orders/OrderPage.tsx"], checks_met: [3] },
      {
        finish: ({ allowed }) => ({
          summary: allowed
            ? "Added a notes column to orders and ran the migration on the local database: 1 migration applied, no existing rows changed. The order page shows the note under the delivery address when there is one. 12 order tests pass."
            : "Added a notes column to orders and wrote the migration, but did not run it, as you asked: run npm run db:migrate when you are ready. The order page shows the note under the delivery address when there is one. 12 order tests pass.",
          tests: "pass",
          pr_url: PR("acme-store", 143),
          checks_met: allowed ? [1, 2, 3] : [1, 3],
        }),
      },
    ],
  },

  {
    name: "pricing-copy",
    project: "marketing-site",
    startAt: 45,
    title: "Rewrite the pricing page copy",
    task: "Rewrite the pricing page copy. Make it shorter and clearer, and lead with what's free.",
    steps: [
      { say: "I'll read the current page and check each claim against the plan limits before rewriting." },
      {
        begin: {
          goal: "The pricing page says in plain words what each plan costs and what's free, in half the words.",
          checks: ["The headline says what's free", "Each plan is described in one sentence", "Every number matches the plan limits"],
          tasks: ["Read the current page and the plans", "Write the new headline", "Rewrite the plan descriptions"],
        },
      },
      { start: "Read the current page and the plans", doing: "Reading the current pricing page", approach: "Checks every claim against the plan limits in the code." },
      { read: "src/pages/pricing.astro" },
      { read: "src/content/pricing.md" },
      { wait: 4 },
      { read: "src/components/PricingTable.astro" },
      { grep: "visits" },
      { done: "Read the current page and the plans", note: "410 words; the headline doesn't mention price" },
      { start: "Write the new headline", doing: "Writing headline options", approach: "Drafts three headlines and asks you to pick, since the headline sets the tone for the whole page." },
      { wait: 8 },
      {
        ask: {
          question: "Which headline should the pricing page lead with?",
          context: "The page now opens with \"Flexible plans for teams of every size\", which says nothing about price. Every plan starts free for the first 1,000 visits a month.",
          options: [
            { title: "Start free. Pay when you grow.", consequence: "Leads with the free tier, short and direct. Matches the wording on the sign-up button." },
            { title: "Simple pricing that grows with you", consequence: "Calm and familiar, but doesn't say that anything is free." },
            { title: "Free for your first 1,000 visits a month", consequence: "The most specific. It has to change whenever the free tier changes." },
          ],
          recommended: "Start free. Pay when you grow.",
          task: "Write the new headline",
        },
      },
    ],
    afterAnswer: ({ option, answer }) => {
      const headline = option ?? answer.split("\n")[0].slice(0, 80);
      return [
        { say: `Using "${headline}" as the headline.` },
        { start: "Write the new headline", doing: "Putting the new headline in", approach: "Replaces the old headline and the intro paragraph under it." },
        { edit: "src/pages/pricing.astro", add: `\n<!-- headline: ${headline} -->\n` },
        { edit: "src/content/pricing.md", add: "\nEvery plan is free for your first 1,000 visits a month. Pay only when you need more.\n" },
        { done: "Write the new headline", files: ["src/pages/pricing.astro", "src/content/pricing.md"], checks_met: [1] },
        { start: "Rewrite the plan descriptions", doing: "Rewriting the plan descriptions", approach: "One sentence per plan: who it's for and the one limit that matters." },
        { edit: "src/components/PricingTable.astro", add: "\n<!-- Starter: for side projects, up to 1,000 visits. Team: for teams of up to 10, 100,000 visits. Business: unlimited visits, SSO and support. -->\n" },
        { bash: "npm run build", desc: "Build the site" },
        { done: "Rewrite the plan descriptions", files: ["src/components/PricingTable.astro"], checks_met: [2, 3] },
        {
          suggest: {
            title: "Add a short pricing FAQ",
            goal: "Answer the three questions sales gets most, right on the page.",
            description: "Most pricing emails ask about going over the limit, annual billing and nonprofit discounts. Three short answers under the table would cover them.",
          },
        },
        {
          finish: {
            summary: `New headline: "${headline}". Each plan now has one sentence on who it's for and its main limit, and the page went from 410 to 190 words. Checked every number against the plan limits; the site builds.`,
            tests: "pass",
            pr_url: PR("marketing-site", 31),
            checks_met: [1, 2, 3],
          },
        },
      ];
    },
  },

  {
    name: "cdn-upgrade",
    project: "marketing-site",
    startAt: 70,
    title: "Upgrade the image CDN SDK to v4",
    task: "Upgrade the image CDN SDK to v4. Fix whatever the upgrade breaks.",
    steps: [
      { say: "I'll read the v4 migration notes, bump the package, then fix the calls it lists as removed." },
      {
        begin: {
          goal: "The site uses @imgcdn/sdk v4, and every image looks the same as before.",
          checks: ["package.json uses @imgcdn/sdk 4.x", "Every image URL still loads", "Image tests pass"],
          tasks: ["Upgrade the package", "Move to the v4 URL builder", "Fix the image tests"],
        },
      },
      { start: "Upgrade the package", doing: "Upgrading @imgcdn/sdk to v4", approach: "Bumps the version, then fixes each call the changelog lists as removed." },
      { read: "package.json" },
      { edit: "package.json", add: "" },
      { bash: "npm install @imgcdn/sdk@4", desc: "Install v4 of the image SDK" },
      { done: "Upgrade the package", files: ["package.json"], checks_met: [1] },
      { start: "Move to the v4 URL builder", doing: "Moving image calls to the v4 URL builder", approach: "v4 replaces imageUrl() with buildUrl({ src, width, format })." },
      { read: "src/lib/images.ts" },
      { grep: "imageUrl(" },
      { edit: "src/lib/images.ts", add: "\n// v4: buildUrl({ src, width, format: \"auto\" }) replaces imageUrl(src, { w, fmt })\n" },
      { wait: 5 },
      { bash: "npm test -- images", desc: "Run the image tests" },
      { say: "2 image tests fail: they expect v3's query parameter order." },
      { wait: 4 },
      { fail: "API Error: 529 Overloaded. Claude Code stopped this turn; send a message to carry on." },
    ],
    afterMessage: () => [
      { say: "Picking up where I stopped: 2 image tests were failing on v4's parameter order." },
      { start: "Fix the image tests", doing: "Fixing the two failing image tests", approach: "The tests compared v3-style URLs; v4 puts format before width." },
      { read: "tests/images.test.ts" },
      { edit: "tests/images.test.ts", add: "\n// v4 orders the query as ?fmt=auto&w=1200\n" },
      { bash: "npm test -- images", desc: "Run the image tests" },
      { done: "Fix the image tests", files: ["tests/images.test.ts"], checks_met: [3] },
      { done: "Move to the v4 URL builder", files: ["src/lib/images.ts"], checks_met: [2] },
      {
        finish: {
          summary: "Upgraded @imgcdn/sdk from 3.8 to 4.1 and moved the 6 image calls to buildUrl(). Two tests compared v3-style URLs; updated them to v4's parameter order. All 14 image tests pass, and the new URLs load the same images.",
          tests: "pass",
          pr_url: PR("marketing-site", 32),
          checks_met: [1, 2, 3],
        },
      },
    ],
  },

  {
    name: "dark-mode",
    project: "weather-widget",
    startAt: 150,
    title: "Add a dark mode toggle to the widget",
    task: "Add a dark mode toggle to the widget. Follow the system setting until someone picks one.",
    steps: [
      { say: "I'll add dark colours to the theme first, then the toggle." },
      {
        begin: {
          goal: "The widget has a light and dark toggle that starts from the system setting and remembers the choice.",
          checks: ["It follows the system setting on first load", "The toggle switches and remembers the choice", "Text contrast passes WCAG AA in both themes"],
          tasks: ["Add dark theme colours", "Add the toggle", "Remember the choice"],
        },
      },
      { start: "Add dark theme colours", doing: "Adding dark theme colours", approach: "Adds a dark set of the theme's colour variables, used when the system or the toggle asks for it." },
      { read: "src/theme.css" },
      { edit: "src/theme.css", add: "@media (prefers-color-scheme: dark) { :root:not([data-theme=light]) { --bg: #161616; --ink: #f2f2f2; --muted: #a3a3a3; --accent: #60a5fa; } }\n[data-theme=dark] { --bg: #161616; --ink: #f2f2f2; --muted: #a3a3a3; --accent: #60a5fa; }\n" },
      { done: "Add dark theme colours", files: ["src/theme.css"], checks_met: [1, 3] },
      { start: "Add the toggle", doing: "Adding the theme toggle", approach: "A small sun and moon button in the widget's corner." },
      { read: "src/Widget.tsx" },
      { wait: 4 },
      {
        write: "src/ThemeToggle.tsx",
        content: `export function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  return (
    <button className="theme-toggle" aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
      {theme === "dark" ? "☀" : "☾"}
    </button>
  );
}
`,
      },
      { edit: "src/Widget.tsx", add: "\n// <ThemeToggle /> in the top right corner\n" },
      { done: "Add the toggle", files: ["src/ThemeToggle.tsx", "src/Widget.tsx"] },
      { start: "Remember the choice", doing: "Remembering the theme choice", approach: "Stores the choice in localStorage; with nothing stored it follows the system." },
      { edit: "src/ThemeToggle.tsx", add: "\n// useTheme(): reads and writes localStorage \"weather-theme\", falls back to prefers-color-scheme\n" },
      { bash: "npm test", desc: "Run the tests" },
      { done: "Remember the choice", files: ["src/ThemeToggle.tsx"], checks_met: [2] },
      {
        finish: {
          summary: "Added a dark theme and a sun and moon toggle in the widget's corner. It follows the system setting until someone picks a theme, then remembers the choice. Text contrast passes WCAG AA in both themes; all 33 tests pass.",
          tests: "pass",
          pr_url: PR("weather-widget", 58),
          checks_met: [1, 2, 3],
        },
      },
    ],
  },
];

// ---------------------------------------------------------------- any other task, in demo mode

const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "make", "add", "fix", "show", "use", "when", "page", "site", "our", "your", "should", "would", "could"]);

/**
 * A believable script for a task the demo does not know: read the files that look
 * related, change two of them, add a test, finish with a pull request.
 * `files` lists the project's files (relative paths), so the steps name real ones.
 */
export function genericScenario(prompt, files = []) {
  const clean = String(prompt ?? "").replace(/\[[a-z-]+:[^\]]*\]/gi, "").trim();
  const first = (clean.split(/(?<=[.!?])\s|\n/)[0] ?? clean).replace(/[.!?]+$/, "").trim() || "Make the change";
  const title = first[0].toUpperCase() + first.slice(1);
  const words = clean.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g)?.filter((w) => !STOP_WORDS.has(w)) ?? [];
  const code = files.filter((f) => /\.(tsx?|jsx?|astro|css|prisma|md)$/.test(f) && !/^tests?\//.test(f) && f !== "README.md");
  const score = (f) => words.filter((w) => f.toLowerCase().includes(w.replace(/s$/, ""))).length;
  const ranked = [...code].sort((a, b) => score(b) - score(a));
  const [f1 = "src/index.ts", f2 = ranked[0] === f1 ? "README.md" : (ranked[1] ?? "README.md")] = ranked;
  const testFile = `tests/${(words.slice(0, 3).join("-") || "change").replace(/[^a-z0-9-]/g, "")}.test.ts`;
  const keyword = words.find((w) => w.length > 4) ?? words[0] ?? "TODO";
  let hash = 0;
  for (const ch of clean) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const repo = files.includes("prisma/schema.prisma") ? "acme-store" : files.some((f) => f.endsWith(".astro")) ? "marketing-site" : files.includes("src/Widget.tsx") ? "weather-widget" : "app";
  const pr = 150 + (hash % 80);
  const lower = title[0].toLowerCase() + title.slice(1);
  return {
    name: "generic",
    title,
    task: clean,
    files: [f1, f2],
    steps: [
      { say: `I'll look at how this works today, then make the change and cover it with a test.` },
      {
        begin: {
          goal: `${title}, without changing anything else.`,
          checks: ["It works as asked", "Existing tests still pass", "A new test covers it"],
          tasks: ["Read the code it touches", "Make the change", "Cover it with a test"],
        },
      },
      { start: "Read the code it touches", doing: "Reading the code it touches", approach: `Starts from ${f1}, where this lives.` },
      { read: f1 },
      { grep: keyword },
      { read: f2 },
      { done: "Read the code it touches" },
      { start: "Make the change", doing: `Working on it: ${lower}`, approach: `Changes ${f1} and ${f2}, and keeps everything else as it is.` },
      { edit: f1, add: `\n// ${title}\n` },
      { edit: f2, add: f2.endsWith(".md") ? `\n${title}.\n` : `\n// ${title}\n` },
      { bash: "npx tsc --noEmit", desc: "Type-check" },
      { done: "Make the change", files: [f1, f2], checks_met: [1] },
      { start: "Cover it with a test", doing: "Adding a test for it", approach: "One test for the new behaviour; the existing tests must still pass." },
      { write: testFile, content: `import { describe, it } from "vitest";\n\ndescribe(${JSON.stringify(title)}, () => {\n  it("works", () => {});\n});\n` },
      { bash: "npm test", desc: "Run the tests" },
      { done: "Cover it with a test", files: [testFile], checks_met: [2, 3] },
      {
        finish: {
          summary: `Done: ${lower}. Changed ${f1} and ${f2}, and added a test in ${testFile}. All tests pass.`,
          tests: "pass",
          pr_url: PR(repo, pr),
          checks_met: [1, 2, 3],
        },
      },
    ],
  };
}
