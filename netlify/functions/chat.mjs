import { getStore } from "@netlify/blobs";
import { createHash } from "node:crypto";

const LIMIT = {tamu: 50, google: 100};
const WINDOW = 3 * 60 * 60 * 1000;

async function who(req, context) {
  const auth = req.headers.get("authorization");
  if (!auth) return {id: "ip-" + createHash("sha256").update(context.ip).digest("hex").slice(0, 32), max: LIMIT.tamu};
  const res = await fetch(new URL("/.netlify/identity/user", req.url), {headers: {Authorization: auth}});
  if (!res.ok) return null;
  const u = await res.json();
  return u.app_metadata?.provider === "google" ? {id: "u-" + u.id, max: LIMIT.google} : null;
}

async function wallet(user) {
  const store = getStore({name: "kredit", consistency: "strong"});
  const w = Math.floor(Date.now() / WINDOW);
  const saved = await store.get(user.id, {type: "json"});
  const used = saved?.w === w ? saved.used : 0;
  const info = n => ({left: Math.max(0, user.max - n), max: user.max, reset: (w + 1) * WINDOW});
  return {store, w, used, info};
}

const M = {
  v12: ["Voltase 1.2", "openrouter", "openrouter/free"],
  v25: ["Voltase 2.5", "groq", ""],
  v35: ["Voltase 3.5", "gemini", "gemini-flash-lite-latest"],
  v40: ["Voltase 4.0", "gemini", "gemini-flash-latest"]
};
const BASE = {openrouter: "https://openrouter.ai/api/v1", groq: "https://api.groq.com/openai/v1"};
const key = p => process.env["KUNCI_" + p.toUpperCase()];
const json = (d, status = 200) => Response.json(d, {status});

export default async (req, context) => {
  if (req.method !== "GET" && req.method !== "POST") return json({error: "Tidak didukung."}, 405);
  const user = await who(req, context);
  if (!user) return json({error: "Sesi habis, masuk lagi."}, 401);
  if (req.method === "GET") {
    const c = await wallet(user);
    const models = Object.entries(M).filter(([, v]) => key(v[1])).map(([id, v]) => ({id, name: v[0]}));
    return json({models, credit: c.info(c.used)});
  }
  try {
    const {m, messages, style} = await req.json();
    if (!Object.hasOwn(M, m) || !key(M[m][1])) return json({error: "Model tidak tersedia."}, 400);
    let [name, prov, model] = M[m];
    const msgs = messages.slice(-11);
    const cost = msgs.some(x => x.f?.some(f => f.d)) ? 3 : 1;
    const c = await wallet(user);
    if (c.used + cost > user.max) return json({error: "Kredit tidak cukup.", credit: c.info(c.used)}, 429);
    const sys = `Kamu adalah Voltase AI, versi ${name}. Kalau ditanya siapa kamu, jawab bahwa kamu Voltase AI. Voltase AI memakai model dari penyedia lain, jadi jangan mengaku membuat model sendiri. Tulis rapi dengan paragraf pendek dan daftar bila perlu. ${String(style || "").slice(0, 500)}`;
    const txt = f => "\n\nIsi file " + f.n + ":\n" + f.x;
    let url, headers, body;
    if (prov === "gemini") {
      url = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent";
      headers = {"x-goog-api-key": key(prov)};
      body = {
        system_instruction: {parts: [{text: sys}]},
        contents: msgs.map(x => ({
          role: x.role === "assistant" ? "model" : "user",
          parts: [{text: x.content}, ...(x.f || []).filter(f => f.d || f.x).map(f => f.d ? {inline_data: {mime_type: f.t, data: f.d}} : {text: txt(f)})]
        }))
      };
    } else {
      if (msgs.some(x => x.f?.some(f => f.d))) return json({error: "Foto, PDF, video, dan audio hanya bisa di Voltase 3.5 atau 4.0."}, 400);
      headers = {Authorization: "Bearer " + key(prov)};
      if (prov === "groq") {
        const list = await (await fetch(BASE.groq + "/models", {headers})).json();
        model = list.data?.map(x => x.id).find(id => /gpt-oss|llama|qwen/.test(id) && !/guard/.test(id));
      }
      url = BASE[prov] + "/chat/completions";
      body = {model, messages: [{role: "system", content: sys}, ...msgs.map(x => ({
        role: x.role === "assistant" ? "assistant" : "user",
        content: x.content + (x.f || []).filter(f => f.x).map(txt).join("")
      }))]};
    }
    const res = await fetch(url, {method: "POST", headers: {...headers, "Content-Type": "application/json"}, body: JSON.stringify(body)});
    const data = await res.json();
    const text = prov === "gemini"
      ? data.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text || "").join("")
      : data.choices?.[0]?.message?.content;
    if (!res.ok || !text) {
      console.error(name, res.status, JSON.stringify(data));
      return json({error: name + " sedang sibuk atau kuota habis (kode " + res.status + ")."}, 502);
    }
    await c.store.setJSON(user.id, {w: c.w, used: c.used + cost});
    return json({text, credit: c.info(c.used + cost)});
  } catch (e) {
    console.error(e);
    return json({error: "Permintaan gagal diproses."}, 500);
  }
};

export const config = {path: "/api/chat", rateLimit: {windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"]}};
