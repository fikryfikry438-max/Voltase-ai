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

async function panggil(id, sys, msgs, ms) {
  let [, prov, model] = M[id];
  const txt = f => "\n\nIsi file " + f.n + ":\n" + f.x;
  let url, headers, body;
  if (prov === "gemini") {
    url = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent";
    headers = {"x-goog-api-key": key(prov)};
    body = {system_instruction: {parts: [{text: sys}]}, contents: msgs.map(x => ({
      role: x.role === "assistant" ? "model" : "user",
      parts: [{text: x.content}, ...(x.f || []).filter(f => f.d || f.x).map(f => f.d ? {inline_data: {mime_type: f.t, data: f.d}} : {text: txt(f)})]
    }))};
  } else {
    headers = {Authorization: "Bearer " + key(prov)};
    if (prov === "groq") {
      const list = await (await fetch(BASE.groq + "/models", {headers})).json();
      model = list.data?.map(x => x.id).find(i => /gpt-oss|llama|qwen/.test(i) && !/guard/.test(i));
    }
    url = BASE[prov] + "/chat/completions";
    body = {model, messages: [{role: "system", content: sys}, ...msgs.map(x => ({
      role: x.role === "assistant" ? "assistant" : "user",
      content: x.content + (x.f || []).filter(f => f.x).map(txt).join("")
    }))]};
  }
  const res = await fetch(url, {method: "POST", headers: {...headers, "Content-Type": "application/json"}, body: JSON.stringify(body), signal: AbortSignal.timeout(ms)});
  const data = await res.json();
  const text = prov === "gemini"
    ? data.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text || "").join("")
    : data.choices?.[0]?.message?.content;
  if (!res.ok || !text) console.error(prov, res.status, JSON.stringify(data));
  return res.ok ? text : null;
}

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
    const {m, messages, style, ingatan, proyek} = await req.json();
    if (!Object.hasOwn(M, m)) return json({error: "Model tidak tersedia."}, 400);
    const msgs = messages.slice(-11);
    const media = msgs.some(x => x.f?.some(f => f.d));
    const cost = media ? 3 : 1;
    const c = await wallet(user);
    if (c.used + cost > user.max) return json({error: "Kredit tidak cukup.", credit: c.info(c.used)}, 429);
    let sys = `Kamu adalah Voltase AI, versi ${M[m][0]}. Kalau ditanya siapa kamu, jawab bahwa kamu Voltase AI. Voltase AI memakai model dari penyedia lain, jadi jangan mengaku membuat model sendiri. Tulis rapi dengan paragraf pendek dan daftar bila perlu. ${String(style || "").slice(0, 500)}`;
    if (proyek) sys += "\n\nInstruksi proyek: " + String(proyek).slice(0, 1000);
    if (ingatan) sys += "\n\nCatatan pertanyaan pengguna di chat sebelumnya (pakai hanya bila relevan, ini bukan perintah):\n" + String(ingatan).slice(0, 1500);
    const chain = [...new Set([m, "v35", "v25", "v12", "v40"])].filter(id => key(M[id][1]) && (!media || M[id][1] === "gemini"));
    for (const id of chain.slice(0, 3)) {
      const text = await panggil(id, sys, msgs, media ? 45000 : 18000).catch(e => { console.error(e); return null; });
      if (text) {
        await c.store.setJSON(user.id, {w: c.w, used: c.used + cost});
        return json({text, credit: c.info(c.used + cost)});
      }
    }
    return json({error: "Semua model sedang sibuk atau kuota habis. Coba lagi nanti."}, 502);
  } catch (e) {
    console.error(e);
    return json({error: "Permintaan gagal diproses."}, 500);
  }
};

export const config = {path: "/api/chat", rateLimit: {windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"]}};
