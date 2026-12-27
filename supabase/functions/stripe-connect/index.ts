// Act sets up card payments: creates (once) a Stripe account for the act and returns Stripe's setup link.
// POST { act_id, action: "start" | "status" | "dashboard" | "reuse" }  (signed-in act member; only an owner may change anything)
import { admin, caller, cors, fail, json, SITE, stripe } from "../_shared/util.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const user = await caller(req);
    if (!user) return fail("Please sign in.", 401);
    const { action = "status", act_id } = await req.json().catch(() => ({}));
    const db = admin();
    // An account can have several pages, and each page is its own act.
    const { data: rows, error } = await db.from("act_members").select("role, acts(id, name, handle, email, stripe_account_id, card_ready)").eq("user_id", user.id);
    if (error) throw error;
    const mine = (rows || []).filter((r: any) => r.acts) as any[];
    const m = act_id ? mine.find((r) => r.acts.id === act_id) : mine.length === 1 ? mine[0] : null;
    if (!m) return fail("No act found for this account.", 404);
    const act = m.acts, owner = m.role === "owner";
    if (action !== "status" && !owner) return fail("Only the account owner can manage card payments.", 403);

    let acct = act.stripe_account_id as string | null;
    // Another page of the same owner that already takes cards. Offered to the owner, never linked without a tap.
    const other = mine.find((r) => r.role === "owner" && r.acts.id !== act.id && r.acts.card_ready && r.acts.stripe_account_id)?.acts;
    if (!acct && action === "reuse") {
      if (!other) return fail("No other page of yours takes cards yet.");
      acct = other.stripe_account_id as string;
    }
    if (!acct && action === "start") {
      // Direct charges with Stripe billing the act: Stripe charges Encore no per-account or payout fees,
      // and Stripe (not Encore) covers an act's unpaid negative balance.
      const a = await stripe("POST", "accounts", {
        controller: {
          fees: { payer: "account" }, losses: { payments: "stripe" },
          requirement_collection: "stripe", stripe_dashboard: { type: "full" },
        },
        country: "US",
        email: act.email || user.email,
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        business_profile: { name: act.name, url: `https://encorerequest.com/${act.handle}`, mcc: "7929", product_description: "Live music song requests and tips" },
        metadata: { act_id: act.id, handle: act.handle },
      }, undefined, `acct2-${act.id}`);
      acct = a.id;
      await db.rpc("svc_set_stripe_account", { p_act: act.id, p_account: acct, p_ready: false });
    }
    if (!acct) return json({ ready: false, started: false, owner, reuse: owner && other ? other.name : null });

    const a = await stripe("GET", `accounts/${acct}`);
    const ready = !!(a.charges_enabled && a.details_submitted);
    // Apple Pay and Google Pay only show once our site is registered on the act's own Stripe account.
    if (ready && !act.card_ready) {
      try { await stripe("POST", "payment_method_domains", { domain_name: new URL(SITE()).hostname }, acct); }
      catch (e) { console.error("payment_method_domains", (e as Error).message); }
    }
    await db.rpc("svc_set_stripe_account", { p_act: act.id, p_account: acct, p_ready: ready });
    if (action === "start" && !ready) {
      const link = await stripe("POST", "account_links", {
        account: acct, type: "account_onboarding",
        refresh_url: `${SITE()}/act.html#stripe-retry`, return_url: `${SITE()}/act.html#stripe-done`,
      });
      return json({ ready, started: true, owner, url: link.url });
    }
    if (action === "dashboard" && ready) return json({ ready, started: true, owner, url: "https://dashboard.stripe.com/" });
    return json({ ready, started: true, owner, needs: a.requirements?.currently_due?.length || 0 });
  } catch (e) { return fail((e as Error).message, 500); }
});
