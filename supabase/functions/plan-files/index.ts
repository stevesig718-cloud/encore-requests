// Encore Plan: shared files between a client and the act.
// POST { a: 'file.upload' | 'file.get' | 'admin.file.upload' | 'admin.file.get', k: eventKey, name?, mime?, data? (base64), id? }
// Client calls need only the event's private key. admin.* calls need the signed-in act member's token.
// Files live in the PRIVATE Storage bucket "plan-files" (never public). Nothing here deletes a file.
// Deploy with "Verify JWT" OFF (clients are not signed in): supabase functions deploy plan-files --no-verify-jwt
import { admin, caller, cors } from "../_shared/util.ts";

const ok = (o: Record<string, unknown>) => new Response(JSON.stringify({ ok: true, ...o }), { headers: { ...cors, "Content-Type": "application/json" } });
const no = (error: string) => new Response(JSON.stringify({ ok: false, error }), { headers: { ...cors, "Content-Type": "application/json" } });

const MAX_FILE = 10 * 1024 * 1024; // 10 MB
const MAX_FILES = 40;              // per event
const TYPES = /^(application\/pdf|image\/(jpeg|png|gif|webp|heic|heif)|text\/(plain|csv)|audio\/(mpeg|mp3|mp4|x-m4a|m4a|wav|x-wav|aac)|application\/(msword|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.ms-excel))$/;

function b64ToBytes(s: string) { const bin = atob(s); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
function bytesToB64(b: Uint8Array) { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const p = await req.json().catch(() => ({}));
    const a = String(p.a || ""), k = String(p.k || "");
    if (!/^[A-Za-z0-9_-]{32}$/.test(k)) return no("not found");
    const db = admin();
    const { data: ev } = await db.from("plan_events").select("id, act_id, couple").eq("key", k).maybeSingle();
    if (!ev) return no("not found");

    let from: "client" | "dj" = "client";
    if (a.startsWith("admin.")) {
      const user = await caller(req);
      if (!user) return no("not allowed");
      const { data: m } = await db.from("act_members").select("user_id").eq("act_id", ev.act_id).eq("user_id", user.id).maybeSingle();
      const { data: ad } = await db.from("admins").select("user_id").eq("user_id", user.id).maybeSingle();
      if (!m && !ad) return no("not allowed");
      from = "dj";
    }
    const list = async () => {
      const { data } = await db.from("plan_files").select("id, name, size, mime, sender, at").eq("event_id", ev.id).order("at");
      return (data || []).map((f) => ({ id: f.id, name: f.name, size: f.size, mime: f.mime, from: f.sender, at: f.at }));
    };

    if (a === "file.upload" || a === "admin.file.upload") {
      const name = String(p.name || "").replace(/[\u0000-\u001f\/\\]/g, " ").trim().slice(0, 120);
      const mime = String(p.mime || "").toLowerCase();
      if (!name || !p.data) return no("no file");
      if (!TYPES.test(mime)) return no("That file type is not allowed. Use PDF, photos, Word, Excel, text or audio files.");
      const bytes = b64ToBytes(String(p.data));
      if (bytes.length > MAX_FILE) return no("That file is over 10 MB.");
      const { count } = await db.from("plan_files").select("id", { count: "exact", head: true }).eq("event_id", ev.id);
      if ((count || 0) >= MAX_FILES) return no(`This event already has ${MAX_FILES} files. Please email anything else.`);
      const id = crypto.randomUUID();
      const path = `${ev.act_id}/${ev.id}/${id}`;
      const up = await db.storage.from("plan-files").upload(path, bytes, { contentType: mime, upsert: false });
      if (up.error) return no("Upload failed. Please try again.");
      const ins = await db.from("plan_files").insert({ id, event_id: ev.id, path, name, size: bytes.length, mime, sender: from });
      if (ins.error) return no("Upload failed. Please try again.");
      return ok({ files: await list() });
    }
    if (a === "file.get" || a === "admin.file.get") {
      const { data: f } = await db.from("plan_files").select("path, name, mime").eq("event_id", ev.id).eq("id", String(p.id || "")).maybeSingle();
      if (!f) return no("not found");
      const dl = await db.storage.from("plan-files").download(f.path);
      if (dl.error || !dl.data) return no("not found");
      return ok({ name: f.name, mime: f.mime, data: bytesToB64(new Uint8Array(await dl.data.arrayBuffer())) });
    }
    return no("unknown action");
  } catch (e) { return no((e as Error).message); }
});
