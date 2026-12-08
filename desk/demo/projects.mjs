/**
 * The dummy projects `npm run desk:demo` creates in demo-projects/: small git repos with
 * just enough code for the demo sessions' file names and activity lines to ring true.
 * Nothing here is ever built or run.
 */

const pkg = (name, description, scripts, dependencies, devDependencies = {}) =>
  JSON.stringify({ name, version: "0.1.0", private: true, description, scripts, dependencies, devDependencies }, null, 2) + "\n";

export const DEMO_PROJECTS = [
  {
    slug: "acme-store",
    name: "Acme Store",
    files: {
      "README.md": `# Acme Store

The Acme online shop: product pages, cart and checkout. Next.js, Stripe for payments, Postgres through Prisma.

## Run it

    npm install
    npm run dev

## Database

\`npm run db:migrate\` applies pending Prisma migrations to the database in \`DATABASE_URL\`.
`,
      "package.json": pkg(
        "acme-store",
        "The Acme online shop",
        { dev: "next dev", build: "next build", test: "vitest run", "db:migrate": "prisma migrate deploy" },
        { next: "16.4.6", react: "19.3.0", stripe: "19.2.0", "@stripe/stripe-js": "8.1.0", "@stripe/react-stripe-js": "4.0.2", "@prisma/client": "7.3.0" },
        { prisma: "7.3.0", vitest: "5.1.2", typescript: "5.9.3" },
      ),
      "src/checkout/CheckoutForm.tsx": `import { CardForm } from "./CardForm";
import { OrderSummary } from "./OrderSummary";
import "./checkout.css";

export function CheckoutForm({ cart }: { cart: Cart }) {
  return (
    <form className="checkout">
      <OrderSummary cart={cart} />
      <CardForm amount={cart.total} currency={cart.currency} />
    </form>
  );
}
`,
      "src/checkout/CardForm.tsx": `import { CardElement, useStripe } from "@stripe/react-stripe-js";

export function CardForm({ amount, currency }: { amount: number; currency: string }) {
  const stripe = useStripe();
  return (
    <fieldset className="card-form">
      <legend>Card</legend>
      <CardElement options={{ hidePostalCode: false }} />
      <button type="submit" disabled={!stripe}>Pay {format(amount, currency)}</button>
    </fieldset>
  );
}
`,
      "src/checkout/OrderSummary.tsx": `export function OrderSummary({ cart }: { cart: Cart }) {
  return (
    <section className="order-summary">
      {cart.lines.map((l) => (
        <div key={l.sku}>{l.name} × {l.quantity}</div>
      ))}
    </section>
  );
}
`,
      "src/checkout/checkout.css": `.checkout { display: grid; gap: 24px; max-width: 480px; margin: 0 auto; }
.card-form { border: 1px solid #e5e5e5; border-radius: 12px; padding: 16px; }
`,
      "src/payments/stripe.ts": `import Stripe from "stripe";

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export async function createPaymentIntent(amount: number, currency: string) {
  return stripe.paymentIntents.create({ amount, currency, automatic_payment_methods: { enabled: true } });
}
`,
      "src/orders/OrderPage.tsx": `export function OrderPage({ order }: { order: Order }) {
  return (
    <main>
      <h1>Order {order.number}</h1>
      <address>{order.shippingAddress}</address>
      <OrderLines lines={order.lines} />
    </main>
  );
}
`,
      "prisma/schema.prisma": `datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model Order {
  id              String   @id @default(cuid())
  number          Int      @unique
  email           String
  shippingAddress String
  total           Int
  createdAt       DateTime @default(now())
}
`,
      "tests/checkout.test.ts": `import { describe, it, expect } from "vitest";

describe("checkout", () => {
  it("charges the cart total", () => {
    expect(totalOf([{ price: 1200, quantity: 2 }])).toBe(2400);
  });
});
`,
    },
  },
  {
    slug: "weather-widget",
    name: "Weather Widget",
    files: {
      "README.md": `# Weather Widget

An embeddable weather widget: today's conditions, an hourly chart and a 7-day forecast. Preact and Vite, data from Open-Meteo.

    npm install
    npm run dev
`,
      "package.json": pkg(
        "weather-widget",
        "An embeddable weather widget",
        { dev: "vite", build: "vite build", test: "vitest run" },
        { preact: "10.27.0" },
        { vite: "7.2.0", vitest: "5.1.2", typescript: "5.9.3" },
      ),
      "src/Widget.tsx": `import { Today } from "./Today";
import { HourlyChart } from "./HourlyChart";
import { Forecast } from "./Forecast";
import "./theme.css";

export function Widget({ place }: { place: Place }) {
  return (
    <div className="widget">
      <Today place={place} />
      <HourlyChart place={place} />
      <Forecast place={place} />
    </div>
  );
}
`,
      "src/Today.tsx": `export function Today({ place }: { place: Place }) {
  return <section className="today">{place.name}</section>;
}
`,
      "src/Forecast.tsx": `import { ForecastDay } from "./ForecastDay";
import "./forecast.css";

export function Forecast({ place }: { place: Place }) {
  const days = useForecast(place, 7);
  return (
    <ol className="forecast">
      {days.map((d) => <ForecastDay key={d.date} day={d} />)}
    </ol>
  );
}
`,
      "src/ForecastDay.tsx": `export function ForecastDay({ day }: { day: Day }) {
  return (
    <li className="forecast-day">
      <span className="weekday">{day.weekday}</span>
      <img src={day.icon} alt={day.summary} />
      <span className="high">{day.high}°</span>
      <span className="low">{day.low}°</span>
    </li>
  );
}
`,
      "src/HourlyChart.tsx": `export function HourlyChart({ place }: { place: Place }) {
  return <svg className="hourly" width={480} height={120} />;
}
`,
      "src/forecast.css": `.forecast { display: flex; gap: 8px; padding: 0; list-style: none; }
.forecast-day { min-width: 72px; display: flex; flex-direction: column; align-items: center; }
`,
      "src/theme.css": `:root { --bg: #ffffff; --ink: #1c1c1c; --muted: #6b6b6b; --accent: #2563eb; }
.widget { background: var(--bg); color: var(--ink); border-radius: 16px; padding: 16px; }
`,
      "src/api.ts": `export async function fetchForecast(lat: number, lon: number) {
  const r = await fetch(\`https://api.open-meteo.com/v1/forecast?latitude=\${lat}&longitude=\${lon}&daily=temperature_2m_max,temperature_2m_min\`);
  return r.json();
}
`,
      "tests/forecast.test.ts": `import { describe, it, expect } from "vitest";

describe("forecast", () => {
  it("shows seven days", () => {
    expect(renderForecast(sampleWeek).querySelectorAll("li")).toHaveLength(7);
  });
});
`,
    },
  },
  {
    slug: "marketing-site",
    name: "Marketing Site",
    files: {
      "README.md": `# Marketing Site

The public site: home, pricing, blog. Astro, images through the image CDN.

    npm install
    npm run dev
`,
      "package.json": pkg(
        "marketing-site",
        "The public marketing site",
        { dev: "astro dev", build: "astro build", test: "vitest run" },
        { astro: "6.1.0", "@imgcdn/sdk": "3.8.2" },
        { vitest: "5.1.2", typescript: "5.9.3" },
      ),
      "src/pages/index.astro": `---
import Layout from "../layouts/Layout.astro";
---
<Layout title="Acme Analytics">
  <h1>Know what your visitors do</h1>
</Layout>
`,
      "src/pages/pricing.astro": `---
import Layout from "../layouts/Layout.astro";
import PricingTable from "../components/PricingTable.astro";
import { Content } from "../content/pricing.md";
---
<Layout title="Pricing">
  <h1>Flexible plans for teams of every size</h1>
  <Content />
  <PricingTable />
</Layout>
`,
      "src/components/PricingTable.astro": `---
const plans = [
  { name: "Starter", price: 0, blurb: "Everything you need to get started with powerful analytics for your growing business." },
  { name: "Team", price: 29, blurb: "Advanced collaboration features designed to help modern teams unlock insights at scale." },
  { name: "Business", price: 99, blurb: "Enterprise-grade capabilities with premium support for organizations that demand more." },
];
---
<div class="plans">{plans.map((p) => <article><h2>{p.name}</h2><p>{p.blurb}</p></article>)}</div>
`,
      "src/content/pricing.md": `Our flexible, transparent pricing is designed to scale alongside your business, whether you're a solo founder
or a global enterprise. Choose the plan that best fits your unique needs and start unlocking actionable insights today.
`,
      "src/layouts/Layout.astro": `---
const { title } = Astro.props;
---
<html lang="en"><head><title>{title}</title></head><body><slot /></body></html>
`,
      "src/lib/images.ts": `import { imageUrl } from "@imgcdn/sdk";

export function heroImage(src: string, width: number) {
  return imageUrl(src, { w: width, fmt: "auto" });
}
`,
      "tests/images.test.ts": `import { describe, it, expect } from "vitest";
import { heroImage } from "../src/lib/images";

describe("images", () => {
  it("builds CDN URLs", () => {
    expect(heroImage("hero.jpg", 1200)).toBe("https://cdn.imgcdn.io/hero.jpg?w=1200&fmt=auto");
  });
});
`,
    },
  },
];
