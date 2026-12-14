// Membership levels: opens Stripe Checkout for Pro or Premium, or the Stripe billing portal to change or cancel.
// POST { action: "checkout", plan: "pro"|"premium" } or { action: "portal" }  (signed-in act member)
// Secrets: STRIPE_SECRET_KEY, STRIPE_PRICE_PRO, STRIPE_PRICE_PREMIUM (monthly price ids from Stripe).
import { admin, caller, cors, fail, json, SITE, stripe } from "../_shared/util.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const user = await caller(req);
    if (!user) return fail("Please sign in.", 401);
    const { action, plan } = await req.json().catch(() => ({}));
    const db = admin();
    const { data: m } = await db.from("act_members").select("acts(id, name, handle, email, plan, stripe_customer_id)").eq("user_id", user.id).limit(1).maybeSingle();
    const act = (m as any)?.acts;
    if (!act) return fail("No act found for this account.", 404);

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
