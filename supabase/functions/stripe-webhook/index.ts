// Stripe tells Encore when a membership starts, renews, changes or ends. Deploy with JWT verification OFF.
// Secrets: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET (whsec_...), STRIPE_PRICE_PRO, STRIPE_PRICE_PREMIUM.
// Stripe events to send here: customer.subscription.created, .updated, .deleted, account.updated.
import { admin, fail, json, stripe } from "../_shared/util.ts";

async function verify(body: string, header: string | null, secret: string) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = parts["t"]; const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => s.length === hex.length && [...s].every((c, i) => c === hex[i]));
}

Deno.serve(async (req) => {
  const body = await req.text();
  const ok = await verify(body, req.headers.get("Stripe-Signature"), Deno.env.get("STRIPE_WEBHOOK_SECRET") || "");
  if (!ok) return fail("Bad signature", 400);
  const ev = JSON.parse(body);
  const db = admin();
  try {
    if (ev.type?.startsWith("customer.subscription.")) {
      const sub = ev.data.object;
      // Re-read from Stripe so an old or replayed event can't set a stale plan.
      const fresh = await stripe("GET", `subscriptions/${sub.id}`);
      const actId = fresh.metadata?.act_id;
      if (!actId) return json({ ignored: "no act" });
      const priceId = fresh.items?.data?.[0]?.price?.id;
      const plan = priceId === Deno.env.get("STRIPE_PRICE_PREMIUM") ? "premium" : priceId === Deno.env.get("STRIPE_PRICE_PRO") ? "pro" : "free";
      // Newer Stripe API versions keep the renewal date on the subscription item.
      const ends = fresh.current_period_end ?? fresh.items?.data?.[0]?.current_period_end;
      const live = ["active", "trialing", "past_due"].includes(fresh.status);
      await db.rpc("svc_set_plan", {
        p_act: actId, p_plan: live ? plan : "free",
        p_renews: live && ends ? new Date(ends * 1000).toISOString() : null,
        p_customer: typeof fresh.customer === "string" ? fresh.customer : null,
      });
    } else if (ev.type === "account.updated") {
      const a = ev.data.object;
      const actId = a.metadata?.act_id;
      if (actId) await db.rpc("svc_set_stripe_account", { p_act: actId, p_account: a.id, p_ready: !!(a.charges_enabled && a.details_submitted) });
    }
    return json({ received: true });
  } catch (e) { return fail((e as Error).message, 500); }
});
