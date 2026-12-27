// Membership levels: opens Stripe Checkout for Pro or Premium, or the Stripe billing portal to change or cancel.
// POST { action: "checkout", plan: "pro"|"premium" } or { action: "portal" }, plus act_id  (signed-in owner)
// Secrets: STRIPE_SECRET_KEY, STRIPE_PRICE_PRO, STRIPE_PRICE_PREMIUM (monthly price ids from Stripe).
import { admin, caller, cors, fail, json, SITE, stripe } from "../_shared/util.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const user = await caller(req);
    if (!user) return fail("Please sign in.", 401);
    const { action, plan, act_id } = await req.json().catch(() => ({}));
    const db = admin();
    // An account can have several pages, and each page is its own act.
    const { data: rows, error } = await db.from("act_members").select("role, acts(id, name, handle, email, plan, stripe_customer_id)").eq("user_id", user.id);
    if (error) throw error;
    const mine = (rows || []).filter((r: any) => r.acts) as any[];
    const m = act_id ? mine.find((r) => r.acts.id === act_id) : mine.length === 1 ? mine[0] : null;
    if (!m) return fail("No act found for this account.", 404);
    if (m.role !== "owner") return fail("Only the account owner can manage the membership.", 403);
    const act = m.acts;
    if (action !== "portal") {
      // One membership covers every page of the account, so never sell a second one.
      const { data: src, error: e } = await db.rpc("plan_source", { p_act: act.id });
      if (e) throw e;
      if (src) return fail("You already have a membership.");
    }

    let customer = act.stripe_customer_id as string | null;
    if (!customer) {
      const c = await stripe("POST", "customers", { email: act.email || user.email, name: act.name, metadata: { act_id: act.id, handle: act.handle } }, undefined, `cust-${act.id}`);
      customer = c.id;
      await db.rpc("svc_set_plan", { p_act: act.id, p_plan: act.plan || "free", p_renews: null, p_customer: customer });
    }
    const back = `${SITE()}/act.html#plan`;
    if (action === "portal") {
      const s = await stripe("POST", "billing_portal/sessions", { customer, return_url: back });
      return json({ url: s.url });
    }
    const price = plan === "premium" ? Deno.env.get("STRIPE_PRICE_PREMIUM") : plan === "pro" ? Deno.env.get("STRIPE_PRICE_PRO") : null;
    if (!price) return fail("That plan isn't available yet.");
    const s = await stripe("POST", "checkout/sessions", {
      mode: "subscription", customer,
      line_items: [{ price, quantity: 1 }],
      success_url: `${back}-done`, cancel_url: back,
      allow_promotion_codes: true,
      subscription_data: { metadata: { act_id: act.id, plan } },
      metadata: { act_id: act.id, plan },
    });
    return json({ url: s.url });
  } catch (e) { return fail((e as Error).message, 500); }
});
