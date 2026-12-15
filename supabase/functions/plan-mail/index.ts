// Encore Plan emails: sends what svc_plan_mail_due() says is due, through Resend.
// Called every 15 minutes by pg_cron (supabase/plan-mail-cron.sql). Anyone may call it: it only
// ever sends emails that are due, and each one at most once (claimed in plan_email_log first).
// Secrets (Supabase > Edge Functions > Secrets): RESEND_API_KEY (Steve pastes it; never in the repo).
// Optional: MAIL_FROM (default plan@encoremix.com), SITE_URL (default https://encoremix.com).
// Self-contained (no ../_shared import) so it can be pasted into the dashboard editor.
// Deploy with "Verify JWT" OFF: supabase functions deploy plan-mail --no-verify-jwt
import { createClient } from "npm:@supabase/supabase-js@2";

const SITE = (Deno.env.get("SITE_URL") || "https://encoremix.com").replace(/\/$/, "");
const FROM = Deno.env.get("MAIL_FROM") || "plan@encoremix.com";
const MAX_PER_RUN = 60; // Resend free plan: 100 a day

type Item = Record<string, any>;
const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "Content-Type": "application/json" } });

function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}
function fmtDate(ymd: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || "")) return ymd || "";
  return new Date(ymd + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}
function firstNames(couple: string) {
  const name = String(couple || "").trim();
  const parts = name.split(/\s*(?:&|\band\b|\+|,)\s*/i).filter(Boolean);
  if (!parts.length) return "there";
  // "Alex Smith & Jordan Lee" -> "Alex & Jordan"; "Maria Lopez" -> "Maria"; "Acme Holiday Party" stays whole.
  if (parts.length === 1 && name.split(/\s+/).length > 2) return name;
  return parts.map((p) => p.trim().split(/\s+/)[0]).join(" & ");
}
const SECTION: Record<string, string> = { form: "planning form", timeline: "timeline", music: "music lists" };

function links(key: string) {
  const k = encodeURIComponent(key);
  return {
    portal: `${SITE}/plan/event.html?event=${k}`,
    form: `${SITE}/plan.html?k=${k}#form`,
    music: `${SITE}/plan.html?k=${k}#music`,
    timeline: `${SITE}/plan/timeline.html?event=${k}`,
    survey: `${SITE}/plan/survey.html?event=${k}`,
    events: `${SITE}/plan/events.html`,
  };
}

/** Builds {subject, text} for one due email. */
function compose(it: Item): { subject: string; text: string } | null {
  const kind = String(it.kind || "");
  const who = firstNames(it.couple);
  const word = /wedding/i.test(it.type || "") ? "wedding" : "event";
  const sign = [it.signer || it.business, it.signer ? it.business : "", it.phone].filter(Boolean).join("\n");
  const open = (it.open || []).map((s: string) => SECTION[s] || s);
  const openTxt = open.length ? open.join(", ") : "nothing, you're all set";
  const L = it.key ? links(it.key) : links("");
  const when = fmtDate(it.date) + (it.venue ? ` at ${it.venue}` : "");

  switch (true) {
    case kind === "welcome":
      return {
        subject: `Your ${word} planner is ready, ${who}!`,
        text: `Hi ${who},\n\nWe're so excited to be part of your ${word} on ${when}!\n\nYour private planning page is ready. It has three short steps, and everything saves as you go, so you can come back anytime:\n\n1. Planning form (names, vendors and special moments): ${L.form}\n2. Timeline: ${L.timeline}\n3. Music (must play, do not play and more): ${L.music}\n\nOr open everything from one place: ${L.portal}\n\nYou can also message us and share files there. Please keep these links private, since anyone with them can see your plans.\n\nTalk soon,\n${sign}`,
      };
    case kind === "form-due":
      return {
        subject: `${it.daysLeft} days to go: time for your planning form`,
        text: `Hi ${who},\n\n${it.daysLeft} days to go! Now is a great time to fill in your planning form: your special moments, introductions and vendor contacts.\n\nOpen your planning form: ${L.form}\n\nStill open: ${openTxt}.\n\nThanks,\n${sign}`,
      };
    case kind === "music-final":
      return {
        subject: `Time to pick your music, ${who}`,
        text: `Hi ${who},\n\nYour ${word} is ${it.daysLeft} days away, so now is a great time to work on your music: your must play and do not play songs, plus anything special for your big moments.\n\nOpen your music lists: ${L.music}\n\nCan't find a song? Type it in anyway.\n\nThanks,\n${sign}`,
      };
    case kind === "timeline-confirm":
      return {
        subject: `Please check your timeline for ${fmtDate(it.date)}`,
        text: `Hi ${who},\n\nTwo weeks to go! Please take a look at your timeline and make sure the order and times match what your venue and planner have.\n\nReview your timeline: ${L.timeline}\n\nStill open: ${openTxt}.\n\nSee you soon,\n${sign}`,
      };
    case kind === "final-week":
      return {
        subject: `One week to go: a few details are still open`,
        text: `Hi ${who},\n\nOne week to go! A few things are still open in your planner: ${openTxt}.\n\nOpen your planner: ${L.portal}\n\nIf it's easier, just reply with the details and we'll fill them in for you.\n\nThanks,\n${sign}`,
      };
    case kind === "thank-you": {
      // Review links go to everyone, whatever they think of us (no review gating).
      const revs = (Array.isArray(it.reviews) ? it.reviews : []).filter((r: Item) => /^https:\/\//.test(r.url || ""));
      const revTxt = revs.length ? `\n\nIf you have a minute, a public review helps a small business like ours more than anything:\n${revs.map((r: Item) => `${r.name}: ${r.url}`).join("\n")}` : "";
      return {
        subject: `Thank you, ${who}!`,
        text: `Hi ${who},\n\nThank you for letting us be part of your ${word}. We hope you had an amazing time!\n\nWould you tell us how we did? It takes about a minute: ${L.survey}${revTxt}\n\nThank you again,\n${sign}`,
      };
    }
    case kind.startsWith("msg:"):
      return {
        subject: `New message from ${it.couple}`,
        text: `${it.couple} (${fmtDate(it.date)}) sent you a message in Encore Plan:\n\n"${it.text}"\n\nReply from your Events page (Open, then Messages): ${L.events}`,
      };
    case kind.startsWith("done:"):
      return {
        subject: `${it.couple} finished their ${SECTION[it.section] || it.section}`,
        text: `${it.couple} marked their ${SECTION[it.section] || it.section} complete for ${when}.\n\nStill open: ${openTxt}.\n\nSee it on your Events page: ${L.events}`,
      };
    case kind === "survey-in":
      return {
        subject: `${it.couple} rated you ${it.rating} out of 5`,
        text: `${it.couple} filled in their post-event survey and rated you ${it.rating} out of 5.\n\nSee all their answers under Business, then Surveys: ${SITE}/plan/business.html`,
      };
    case kind.startsWith("lead:"): {
      const l = it.lead || {};
      const lines = [
        `Name: ${l.name}`, `Email: ${l.email}`, l.phone ? `Phone: ${l.phone}` : "", `Date: ${fmtDate(l.date)}${l.available === false ? " (you already have an event that day)" : ""}`,
        l.type ? `Event: ${l.type}` : "", l.venue ? `Venue: ${l.venue}` : "", l.guests ? `Guests: ${l.guests}` : "",
        Number(l.estimate) > 0 ? `Their estimate: $${Math.round(Number(l.estimate) / 100).toLocaleString("en-US")}` : "",
        l.message ? `\nMessage: ${l.message}` : "",
      ].filter(Boolean);
      return {
        subject: `New quote request: ${l.name}, ${fmtDate(l.date)}`,
        text: `You have a new request from your Instant Quote page.\n\n${lines.join("\n")}\n\nSee all requests under Business, then Leads: ${SITE}/plan/business.html`,
      };
    }
  }
  return null;
}

function toHtml(text: string, business: string) {
  const body = esc(text)
    .replace(/https:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#7a5a00">${u}</a>`)
    .split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, "<br>")}</p>`).join("");
  return `<!DOCTYPE html><html><body style="margin:0;background:#f4f4f6;padding:24px 12px;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#15171c">` +
    `<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:24px">${body}</div>` +
    `<p style="max-width:560px;margin:12px auto 0;font-size:12px;color:#777;text-align:center">Sent by Encore for ${esc(business)}.</p></body></html>`;
}

function fromHeader(business: string) {
  const name = String(business || "Encore").replace(/["<>\r\n\\]/g, "").slice(0, 60);
  return `"${name}" <${FROM}>`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok");
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return json({ ok: false, error: "RESEND_API_KEY is not set" });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const { data: due, error } = await db.rpc("svc_plan_mail_due");
  if (error) return json({ ok: false, error: error.message });
  const items: Item[] = Array.isArray(due) ? due : [];
  let sent = 0, failed = 0, skipped = 0;

  for (const it of items.slice(0, MAX_PER_RUN)) {
    const msg = compose(it);
    if (!msg || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(it.to || "")) { skipped++; continue; }
    const { data: id } = await db.rpc("svc_plan_mail_claim", { p_act: it.act, p_event: it.event || null, p_kind: it.kind, p_to: it.to });
    if (!id) { skipped++; continue; } // someone else already sent it
    const isAlert = /^(msg|done|lead):|^survey-in$/.test(it.kind);
    const payload: Record<string, unknown> = {
      from: isAlert ? `"Encore Plan" <${FROM}>` : fromHeader(it.business),
      to: [it.to], subject: msg.subject, text: msg.text, html: toHtml(msg.text, it.business),
    };
    if (!isAlert && it.replyTo) payload.reply_to = it.replyTo;           // clients reply straight to the act
    if (it.kind.startsWith("lead:") && it.lead?.email) payload.reply_to = it.lead.email;
    let result = "sent";
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": `plan-mail-${id}` },
        body: JSON.stringify(payload),
      });
      const out = await r.json().catch(() => ({}));
      if (r.ok) { sent++; result = "sent " + (out.id || ""); }
      else { failed++; result = `error ${r.status}: ${out.message || out.name || ""}`; }
    } catch (e) { failed++; result = "error: " + (e as Error).message; }
    await db.rpc("svc_plan_mail_done", { p_id: id, p_result: result });
  }
  return json({ ok: true, due: items.length, sent, failed, skipped });
});
