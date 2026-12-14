// Encore Plan: clients pay deposits and balances online by card (Stripe Checkout).
// The money goes straight to the ACT's own Stripe account (Stripe Connect direct charge, set up in
// the dashboard's "Set up card payments"). Encore takes PLAN_FEE_PERCENT (default 0) as an application fee.
// POST { a: 'pay.start', k, amount (cents), kind: 'deposit'|'balance'|'payment' }  -> { ok, url }
// POST { a: 'pay.confirm', k, session }                                          -> { ok, status }
// Deploy with "Verify JWT" OFF (clients are not signed in): supabase functions deploy plan-pay --no-verify-jwt
import { admin, cors, SITE, stripe } from "../_shared/util.ts";

const out = (o: Record<string, unknown>) => new Response(JSON.stringify(o), { headers: { ...cors, "Content-Type": "application/json" } });
const no = (error: string) => out({ ok: false, error });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const p = await req.json().catch(() => ({}));
    const k = String(p.k || "");
    if (!/^[A-Za-z0-9_-]{32}$/.test(k)) return no("not found");
    const db = admin();
    const { data: ev } = await db.from("plan_events").select("id, act_id, couple, date, email").eq("key", k).maybeSingle();
    if (!ev) return no("not found");
    const { data: act } = await db.from("acts").select("name, stripe_account_id, card_ready").eq("id", ev.act_id).single();
    if (!act?.card_ready || !act.stripe_account_id) return no("online payments are not turned on yet");
    const acct = act.stripe_account_id;

    if (p.a === "pay.start") {
      const { data: m } = await db.rpc("plan_api", { body: { a: "money", k } });
      if (!m?.ok) return no(m?.error || "not found");
      if (m.contract === "sent") return no("please sign your contract first");
      if (m.total <= 0) return no("no price set yet");
      const amount = Math.round(Number(p.amount) || 0);
      if (amount < 100) return no("the smallest payment is $1");
      if (amount > m.balance) return no("that is more than the balance");
      const kind = p.kind === "deposit" || p.kind === "balance" ? p.kind : "payment";
      const { data: row, error } = await db.from("plan_payments")
        .insert({ event_id: ev.id, amount, method: "stripe", status: "pending", kind }).select("id").single();
      if (error || !row) return no("could not start the payment");
      const base = `${SITE()}/plan/pay.html?event=${encodeURIComponent(k)}`;
      const label = `${kind === "deposit" ? "Deposit" : kind === "balance" ? "Balance" : "Payment"}: ${ev.couple || "Event"}, ${ev.date} (${act.name})`;
      const feePct = Number(Deno.env.get("PLAN_FEE_PERCENT") || 0);
      const email = String(ev.email || "").split(/[,;\s]/)[0];
      const s = await stripe("POST", "checkout/sessions", {
        mode: "payment",
        line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: amount, product_data: { name: label.slice(0, 120) } } }],
        success_url: `${base}&session={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}&cancelled=1`,
        customer_email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : undefined,
        metadata: { plan_payment: row.id, event: ev.id },
        payment_intent_data: {
          description: label.slice(0, 200), metadata: { plan_payment: row.id, event: ev.id },
          application_fee_amount: feePct > 0 ? Math.round(amount * feePct / 100) : undefined,
        },
      }, acct, `plan-${row.id}`);
      await db.from("plan_payments").update({ stripe_session: s.id }).eq("id", row.id);
      return out({ ok: true, url: s.url });
    }

    if (p.a === "pay.confirm") {
      const session = String(p.session || "");
      if (!/^cs_[A-Za-z0-9_]+$/.test(session)) return no("bad session");
      const { data: row } = await db.from("plan_payments").select("id, status, amount").eq("event_id", ev.id).eq("stripe_session", session).maybeSingle();
      if (!row) return no("not found");
      if (!["pending", "processing"].includes(row.status)) return out({ ok: true, status: row.status });
      const s = await stripe("GET", `checkout/sessions/${session}?expand[]=payment_intent`, undefined, acct);
      if (s.metadata?.plan_payment !== row.id) return no("session does not match this event");
      const pi = s.payment_intent && typeof s.payment_intent === "object" ? s.payment_intent : null;
      let status = row.status;
      if (s.payment_status === "paid" || pi?.status === "succeeded") status = "paid";
      else if (s.status === "expired") status = "expired";
      else if (s.status === "complete" && pi?.status === "processing") status = "processing";
      else if (s.status === "complete" && pi && ["requires_payment_method", "canceled"].includes(pi.status)) status = "failed";
      if (status !== row.status) {
        await db.rpc("svc_plan_set_payment", { p_id: row.id, p_status: status, p_intent: pi?.id || null, p_amount: s.amount_total ? Number(s.amount_total) : null });
      }
      return out({ ok: true, status });
    }
    return no("unknown action");
  } catch (e) { return no((e as Error).message); }
});
