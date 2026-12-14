// Act sets up card payments: creates (once) a Stripe Express account for the act and returns Stripe's setup link.
// POST { action: "start" | "status" }  (signed-in act member)
import { admin, caller, cors, fail, json, SITE, stripe } from "../_shared/util.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const user = await caller(req);
    if (!user) return fail("Please sign in.", 401);
    const { action = "status" } = await req.json().catch(() => ({}));
    const db = admin();
    const { data: m } = await db.from("act_members").select("act_id, acts(id, name, handle, email, stripe_account_id)").eq("user_id", user.id).limit(1).maybeSingle();
    const act = (m as any)?.acts;
    if (!act) return fail("No act found for this account.", 404);

    let acct = act.stripe_account_id as string | null;
    if (!acct && action === "start") {
      const a = await stripe("POST", "accounts", {
        type: "express", country: "US",
        email: act.email || user.email,
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        business_profile: { name: act.name, url: `https://encorerequest.com/${act.handle}`, mcc: "7929", product_description: "Live music song requests and tips" },
        metadata: { act_id: act.id, handle: act.handle },
      }, undefined, `acct-${act.id}`);
      acct = a.id;
      await db.rpc("svc_set_stripe_account", { p_act: act.id, p_account: acct, p_ready: false });
    }
    if (!acct) return json({ ready: false, started: false });

    const a = await stripe("GET", `accounts/${acct}`);
    const ready = !!(a.charges_enabled && a.details_submitted);
    await db.rpc("svc_set_stripe_account", { p_act: act.id, p_account: acct, p_ready: ready });
    if (action === "start" && !ready) {
      const link = await stripe("POST", "account_links", {
        account: acct, type: "account_onboarding",
        refresh_url: `${SITE()}/act.html#stripe-retry`, return_url: `${SITE()}/act.html#stripe-done`,
      });
      return json({ ready, started: true, url: link.url });
    }
    if (action === "dashboard" && ready) {
      const l = await stripe("POST", `accounts/${acct}/login_links`);
      return json({ ready, started: true, url: l.url });
    }
    return json({ ready, started: true, needs: a.requirements?.currently_due?.length || 0 });
  } catch (e) { return fail((e as Error).message, 500); }
});
