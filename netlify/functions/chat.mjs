const M = {
  v12: ["Voltase 1.2", "openrouter", "openrouter/free"],
  v25: ["Voltase 2.5", "groq", ""],
  v35: ["Voltase 3.5", "gemini", "gemini-flash-lite-latest"],
  v40: ["Voltase 4.0", "gemini", "gemini-flash-latest"]
};
const BASE = {openrouter: "https://openrouter.ai/api/v1", groq: "https://api.groq.com/openai/v1"};
const key = p => process.env["KUNCI_" + p.toUpperCase()];
const json = (d, status = 200) => Response.json(d, {status});

export default async req => {
  if (req.method === "GET") return json(Object.entries(M).filter(([, v]) => key(v[1])).map(([id, v]) => ({id, name: v[0]})));
  if (req.method !== "POST") return json({error: "Tidak didukung."}, 405);
  try {
    const {m, messages, style} = await req.json();
    if (!Object.hasOwn(M, m) || !key(M[m][1])) return json({error: "Model tidak tersedia."}, 400);
    let [name, prov, model] = M[m];
    const msgs = messages.slice(-11);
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
    return json({text});
  } catch (e) {
    console.error(e);
    return json({error: "Permintaan gagal diproses."}, 500);
  }
};

export const config = {path: "/api/chat", rateLimit: {windowLimit: 10, windowSize: 60, aggregateBy: ["ip", "domain"]}};
