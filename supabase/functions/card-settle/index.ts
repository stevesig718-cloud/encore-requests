// Act taps Played or Skip: charges the held card for Played, releases the hold for Skip (guest pays nothing).
// POST { request_id }  (signed-in act member). Reads the request's status from the database, never from the caller.
import { admin, caller, cors, fail, json, stripe } from "../_shared/util.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const user = await caller(req);
    if (!user) return fail("Please sign in.", 401);
    const { request_id } = await req.json().catch(() => ({}));
    const db = admin();
    const { data: r } = await db.from("requests").select("id, act_id, status, stripe_pi, card_status, pay_method").eq("id", request_id).maybeSingle();
    if (!r) return fail("Request not found.", 404);
    const { data: mem } = await db.from("act_members").select("act_id").eq("act_id", r.act_id).eq("user_id", user.id).maybeSingle();
    if (!mem) return fail("Not your request.", 403);
    if (r.pay_method !== "card" || !r.stripe_pi) return json({ card_status: r.card_status });
    const { data: a } = await db.from("acts").select("stripe_account_id").eq("id", r.act_id).single();
    const acct = a!.stripe_account_id;
    let pi = await stripe("GET", `payment_intents/${r.stripe_pi}`, undefined, acct);

    if (r.status === "played" && pi.status === "requires_capture") {
      pi = await stripe("POST", `payment_intents/${pi.id}/capture`, {}, acct, `capture-${r.id}`);
    } else if (r.status === "skipped" && ["requires_capture", "requires_payment_method", "requires_confirmation", "requires_action"].includes(pi.status)) {
      pi = await stripe("POST", `payment_intents/${pi.id}/cancel`, {}, acct, `cancel-${r.id}`);
    }
    const map: Record<string, string> = { succeeded: "charged", canceled: "released", requires_capture: "held" };
    const cs = map[pi.status] || (r.card_status === "pending" ? "pending" : "failed");
    await db.rpc("svc_set_card", { p_request: r.id, p_pi: null, p_status: cs, p_paid: pi.status === "succeeded" });
    return json({ card_status: cs });
  } catch (e) { return fail((e as Error).message, 500); }
});
