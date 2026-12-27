// Guest card tips: places a HOLD (manual capture) on the guest's card. Nothing is charged until the act taps Played.
// POST { request_id, token, check? }  (no sign-in; the guest's random token proves it's their request)
import { admin, cors, fail, json, stripe } from "../_shared/util.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { request_id, token, check } = await req.json().catch(() => ({}));
    if (!request_id || !token) return fail("Missing request.");
    const db = admin();
    const { data: r } = await db.from("requests").select("id, act_id, song, artist, tip, guest_fee, pay_method, status, guest_token, stripe_pi, card_status").eq("id", request_id).maybeSingle();
    if (!r || r.guest_token !== token) return fail("Request not found.", 404);
    if (r.pay_method !== "card") return fail("This request isn't a card tip.");
    const { data: a } = await db.from("acts").select("name, stripe_account_id, card_ready, fee_percent").eq("id", r.act_id).single();
    if (!a?.card_ready || !a.stripe_account_id) return fail("Card payments are not set up for this act.");
    const acct = a.stripe_account_id;

    if (r.stripe_pi) {
      const pi = await stripe("GET", `payment_intents/${r.stripe_pi}`, undefined, acct);
      if (pi.status === "requires_capture") {
        if (r.card_status !== "held") await db.rpc("svc_set_card", { p_request: r.id, p_pi: null, p_status: "held", p_paid: null });
        return json({ status: "held" });
      }
      if (check) return json({ status: pi.status });
      if (["requires_payment_method", "requires_confirmation", "requires_action"].includes(pi.status)) return json({ client_secret: pi.client_secret, status: pi.status, amount: pi.amount });
      return json({ status: pi.status });
    }
    if (check) return json({ status: "none" });
    if (r.status !== "new") return fail("This request was already handled.");

    const tip = Math.round(Number(r.tip) * 100), guestFee = Math.round(Number(r.guest_fee || 0) * 100);
    const cents = tip + guestFee;
    // Encore keeps the guest's service fee. Only when there is no guest fee does it take a percentage of the tip.
    const fee = guestFee > 0 ? guestFee : Math.round(tip * Number(a.fee_percent ?? 5) / 100);
    // Direct charge on the act's own Stripe account: the act pays Stripe's card fee.
    const pi = await stripe("POST", "payment_intents", {
      amount: cents, currency: "usd", capture_method: "manual",
      application_fee_amount: fee,
      automatic_payment_methods: { enabled: true },
      description: `Song request tip: ${r.song}${r.artist ? " - " + r.artist : ""} (${a.name})`.slice(0, 200),
      statement_descriptor_suffix: "SONG TIP",
      metadata: { request_id: r.id, act_id: r.act_id },
    }, acct, `hold-${r.id}`);
    await db.rpc("svc_set_card", { p_request: r.id, p_pi: pi.id, p_status: "pending", p_paid: null });
    return json({ client_secret: pi.client_secret, status: pi.status, amount: pi.amount });
  } catch (e) { return fail((e as Error).message, 500); }
});
