// Servidor do site Bota pra Moer (Cloudflare Worker).
// Banco de dados: D1 (binding "DB"). Arquivos de música e capas: KV (binding "MEDIA").
// Senhas NUNCA ficam salvas em texto: guardamos só o "hash" (PBKDF2-SHA256).

const ADMIN_USER = "equipebotapramoer";          // usuário do administrador
const MAX_MEDIA = 24 * 1024 * 1024;               // limite do KV: 25 MB por arquivo
const KINDS = new Set(["ut", "ue", "us", "fu", "fc", "pc", "pr"]);
const DOC_KEYS = new Set(["hid", "feat", "am", "ver"]);
const enc = new TextEncoder();

const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
const rnd = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const now = () => Date.now();

/* ---------- limpeza de textos vindos de usuários ----------
   Nenhum texto sai do servidor podendo virar código na página:
   troca < > " e entidades HTML por equivalentes visuais e bloqueia links "javascript:". */
function cleanStr(s) {
  if (/^(javascript|vbscript|data:text|data:application|data:image\/svg)/i.test(s.replace(/[\u0000-\u0020]/g, ""))) return "";
  return s.replace(/</g, "\u2039").replace(/>/g, "\u203A").replace(/"/g, "\u201D").replace(/&(?=#?\w+;?)(?=#|lt|gt|quot|apos|amp)/gi, "\uFF06");
}
function clean(v, depth = 0) {
  if (typeof v === "string") return cleanStr(v);
  if (depth > 30) return null;
  if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !["toString", "valueOf", "__proto__"].includes(k)).map(([k, x]) => [cleanStr(k), clean(x, depth + 1)]));
  return v;
}

/* ---------- plays: valida o que o navegador envia ----------
   Cada música tocada "custa" 30 s: o saldo enche 1 a cada 30 s (máximo 60). */
const PLAY_KEY = /^(t\d{1,16}|\d{1,6}|Pt\d{1,16}|P\d{1,6}|D(t\d{1,16}|\d{1,6}))$/;
function limitPlays(novo, antigo, antes) {
  const out = {};
  const num = (x) => Math.max(0, Math.floor(Number(x) || 0));
  let saldo = antes ? Math.min(60, (antigo._q ?? 60) + (now() - antes) / 30000) : 10;
  const ganho = {};
  for (const k in novo) {
    if (PLAY_KEY.test(k)) {
      const old = num(antigo[k]);
      let v = num(novo[k]);
      if (v > old) {
        const add = Math.min(v - old, Math.floor(saldo));
        saldo -= add;
        ganho[k] = add;
        v = old + add;
      }
      if (v) out[k] = v;
    } else if (/^[LF].{1,80}$/.test(k)) {
      if (num(novo[k])) out[k] = 1; // curtir e seguir: no máximo 1 por conta
    }
  }
  for (const k in novo) {
    const m = /^Y(\d{4}):((t\d{1,16})|\d{1,6})$/.exec(k);
    if (!m) continue;
    // o contador do ano só sobe junto com o contador geral
    const v = Math.min(num(novo[k]), num(antigo[k]) + (ganho[m[2]] || 0));
    if (v) out[k] = v;
  }
  out._q = saldo;
  return out;
}
// cada tipo de item precisa ter o formato que a página espera, senão ela quebra para todos
function validItem(kind, d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  const str = (x) => typeof x === "string";
  if (kind === "ut") return str(d.t) && str(d.a) && str(d.g);
  if (kind === "us") return str(d.n) && !!d.n.trim();
  if (kind === "ue") return Number.isInteger(d.s) && d.s >= 0 && str(d.t);
  if (kind === "fc") return str(d.k);
  return true;
}
// tipos de arquivo aceitos (nada que o navegador possa abrir como página)
const MEDIA_OK = /^(audio\/[\w.+-]+|video\/[\w.+-]+|image\/(jpeg|png|webp|gif)|application\/(ogg|octet-stream))(;.*)?$/i;

function json(o, status = 200, headers = {}) {
  return new Response(JSON.stringify(clean(o)), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers },
  });
}
const fail = (m, s = 400) => json({ error: m }, s);

async function sha256(s) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}
async function hashPw(pw, saltHex) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: unhex(saltHex), iterations: 100000 },
    key,
    256
  );
  return hex(bits);
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/* ---------- banco: cria as tabelas sozinho na primeira vez ---------- */
let ready = null;
function init(env) {
  if (ready) return ready;
  const q = (s) => env.DB.prepare(s);
  ready = env.DB.batch([
    q(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL DEFAULT '', photo TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', is_admin INTEGER NOT NULL DEFAULT 0, salt TEXT NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL)`),
    q(`CREATE TABLE IF NOT EXISTS sessions(th TEXT PRIMARY KEY, user_id TEXT NOT NULL, exp INTEGER NOT NULL)`),
    q(`CREATE TABLE IF NOT EXISTS items(kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, owner TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(kind,id))`),
    q(`CREATE TABLE IF NOT EXISTS docs(key TEXT PRIMARY KEY, data TEXT NOT NULL)`),
    q(`CREATE TABLE IF NOT EXISTS plays(user_id TEXT PRIMARY KEY, c TEXT NOT NULL, updated_at INTEGER NOT NULL)`),
    q(`CREATE TABLE IF NOT EXISTS attempts(k TEXT NOT NULL, ts INTEGER NOT NULL)`),
    q(`CREATE INDEX IF NOT EXISTS attempts_k ON attempts(k, ts)`),
    q(`CREATE TABLE IF NOT EXISTS subs(endpoint TEXT PRIMARY KEY, due INTEGER NOT NULL DEFAULT 0)`),
    q(`CREATE TABLE IF NOT EXISTS cfg(k TEXT PRIMARY KEY, v TEXT NOT NULL)`),
  ])
    .then(() => seedAdmin(env))
    .catch((e) => {
      ready = null;
      throw e;
    });
  return ready;
}

// Cria (uma vez) a conta do administrador a partir das variáveis secretas
// ADMIN_EMAIL e ADMIN_PASSWORD, definidas no painel da Cloudflare.
async function seedAdmin(env) {
  const email = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
  const pw = String(env.ADMIN_PASSWORD || "");
  if (!email || pw.length < 6) return;
  const ex = await env.DB.prepare("SELECT id, is_admin FROM users WHERE email = ?").bind(email).first();
  if (ex) {
    if (!ex.is_admin) await env.DB.prepare("UPDATE users SET is_admin = 1 WHERE id = ?").bind(ex.id).run();
    return;
  }
  const taken = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(ADMIN_USER).first();
  if (taken) return;
  const salt = rnd(16);
  await env.DB.prepare(
    "INSERT INTO users(id,username,email,name,is_admin,salt,hash,created_at) VALUES(?,?,?,?,1,?,?,?)"
  )
    .bind(crypto.randomUUID(), ADMIN_USER, email, "Equipe Bota pra Moer", salt, await hashPw(pw, salt), now())
    .run();
}

/* ---------- sessão (cookie) ---------- */
function getCookie(req, name) {
  const c = req.headers.get("cookie") || "";
  for (const p of c.split(/;\s*/)) {
    const i = p.indexOf("=");
    if (i > 0 && p.slice(0, i) === name) return p.slice(i + 1);
  }
  return "";
}
async function currentUser(req, env) {
  const tok = getCookie(req, "bpm");
  if (!tok || tok.length < 32) return null;
  const th = await sha256(tok);
  const row = await env.DB.prepare(
    "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.th = ? AND s.exp > ?"
  )
    .bind(th, now())
    .first();
  return row ? { ...row, th } : null;
}
async function startSession(env, userId) {
  const tok = rnd(32);
  await env.DB.prepare("INSERT INTO sessions(th,user_id,exp) VALUES(?,?,?)")
    .bind(await sha256(tok), userId, now() + 30 * 86400000)
    .run();
  await env.DB.prepare("DELETE FROM sessions WHERE exp < ?").bind(now()).run();
  return `bpm=${tok}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}`;
}
const pub = (u) => ({
  id: u.id,
  username: u.username,
  name: u.name,
  email: u.email,
  photo: u.photo,
  data: safeParse(u.data, {}),
  is_admin: !!u.is_admin,
});
function safeParse(s, d) {
  try {
    return JSON.parse(s);
  } catch (e) {
    return d;
  }
}
async function body(req) {
  try {
    return await req.json();
  } catch (e) {
    return {};
  }
}

/* ---------- limite de tentativas ---------- */
async function tooMany(env, k, max, windowMs) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM attempts WHERE k = ? AND ts > ?").bind(k, now() - windowMs).first();
  return (r && r.n) >= max;
}
const noteAttempt = (env, k) => env.DB.prepare("INSERT INTO attempts(k,ts) VALUES(?,?)").bind(k, now()).run();

/* ---------- avisos no celular (Web Push) ---------- */
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const EC = { name: "ECDSA", namedCurve: "P-256" };

// as chaves são criadas sozinhas na primeira vez e ficam numa tabela que nenhuma rota expõe
async function vapid(env) {
  const ler = () => env.DB.prepare("SELECT v FROM cfg WHERE k = 'vapid'").first();
  let r = await ler();
  if (!r) {
    const par = await crypto.subtle.generateKey(EC, true, ["sign", "verify"]);
    const v = JSON.stringify({ pub: b64u(await crypto.subtle.exportKey("raw", par.publicKey)), jwk: await crypto.subtle.exportKey("jwk", par.privateKey) });
    await env.DB.prepare("INSERT OR IGNORE INTO cfg(k,v) VALUES('vapid',?)").bind(v).run();
    r = await ler();
  }
  return JSON.parse(r.v);
}

// envia um lote (o plano grátis da Cloudflare limita os envios por pedido); o resto sai nos próximos pedidos
async function enviarPendentes(env, origin) {
  const r = await env.DB.prepare("UPDATE subs SET due = 0 WHERE endpoint IN (SELECT endpoint FROM subs WHERE due = 1 LIMIT 40) RETURNING endpoint").all();
  const lista = r.results || [];
  if (!lista.length) return;
  const k = await vapid(env);
  const chave = await crypto.subtle.importKey("jwk", k.jwk, EC, false, ["sign"]);
  const txt = (o) => b64u(enc.encode(JSON.stringify(o)));
  await Promise.all(lista.map(async ({ endpoint }) => {
    try {
      const dados = txt({ typ: "JWT", alg: "ES256" }) + "." + txt({ aud: new URL(endpoint).origin, exp: Math.floor(now() / 1000) + 43200, sub: origin });
      const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, chave, enc.encode(dados));
      const res = await fetch(endpoint, { method: "POST", headers: { authorization: `vapid t=${dados}.${b64u(sig)}, k=${k.pub}`, ttl: "86400", urgency: "high", "content-length": "0" } });
      if (res.status === 404 || res.status === 410) await env.DB.prepare("DELETE FROM subs WHERE endpoint = ?").bind(endpoint).run();
      else if (!res.ok) console.error("push", res.status, await res.text());
    } catch (e) {
      console.error("push", e);
    }
  }));
}

// marca todos os aparelhos para receber, no máximo uma vez a cada 2 minutos (um CD = um aviso)
async function anunciar(env, d, id) {
  const v = JSON.stringify({ t: String(d.cdn || d.t).slice(0, 120), a: String(d.a).slice(0, 120), id, ts: now() });
  const ant = await env.DB.prepare("SELECT v FROM cfg WHERE k = 'ultimo'").first();
  const recente = ant && now() - (safeParse(ant.v, {}).ts || 0) < 120000;
  if (recente) return;
  await env.DB.prepare("INSERT INTO cfg(k,v) VALUES('ultimo',?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(v).run();
  await env.DB.prepare("UPDATE subs SET due = 1").run();
}

/* ---------- rotas ---------- */
async function route(req, env, url, ctx) {
  const p = url.pathname.replace(/^\/api/, "") || "/";
  const m = req.method;
  const ip = req.headers.get("cf-connecting-ip") || "";

  // proteção simples contra pedidos vindos de outros sites
  if (m !== "GET" && m !== "HEAD" && req.headers.get("x-bpm") !== "1") return fail("Pedido inválido.", 403);

  await init(env);

  if (ctx && m === "GET" && (p === "/items" || p === "/push/latest")) ctx.waitUntil(enviarPendentes(env, url.origin).catch(console.error));

  if (p === "/push/key" && m === "GET") return json({ key: (await vapid(env)).pub });
  if (p === "/push/latest" && m === "GET") {
    const r = await env.DB.prepare("SELECT v FROM cfg WHERE k = 'ultimo'").first();
    return json(r ? safeParse(r.v, {}) : {});
  }
  // capa que aparece dentro da notificação
  if (p === "/push/capa" && m === "GET") {
    const x = await env.DB.prepare("SELECT data FROM items WHERE kind = 'ut' AND id = ?").bind(String(url.searchParams.get("id") || "")).first();
    const d = (x && safeParse(x.data, null)) || {};
    const c = d.ch ? "/api/media/" + d.ch : String(d.c || "");
    const b64 = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(c);
    if (b64) return new Response(Uint8Array.from(atob(b64[2]), (y) => y.charCodeAt(0)), { headers: { "content-type": b64[1], "x-content-type-options": "nosniff" } });
    if (c.startsWith("/api/media/")) return Response.redirect(url.origin + c, 302);
    return Response.redirect(url.origin + "/icon-512-v5.png", 302);
  }
  if (p === "/push/subscribe" && m === "POST") {
    const e = String((await body(req)).endpoint || "");
    let u = null;
    try { u = new URL(e); } catch (x) {}
    if (!u || u.protocol !== "https:" || !PUSH_HOSTS.test(u.hostname) || e.length > 1000) return fail("Aparelho inválido.");
    await env.DB.prepare("INSERT OR IGNORE INTO subs(endpoint,due) VALUES(?,0)").bind(e).run();
    return json({ ok: true });
  }

  /* --- arquivos (músicas e capas) --- */
  if (p.startsWith("/media/")) return media(req, env, p.slice(7), m);

  /* --- conta --- */
  if (p === "/me" && m === "GET") {
    const u = await currentUser(req, env);
    return json({ user: u ? pub(u) : null });
  }

  if (p === "/signup" && m === "POST") {
    const b = await body(req);
    const name = String(b.name || "").trim().slice(0, 60);
    const username = String(b.username || "").trim().toLowerCase();
    const email = String(b.email || "").trim().toLowerCase();
    const pw = String(b.password || "");
    if (!/^[a-z0-9_.]{3,20}$/.test(username)) return fail("Usuário: 3 a 20 caracteres, só letras minúsculas, números, _ ou .");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) return fail("Digite um e-mail válido.");
    if (pw.length < 6) return fail("A senha precisa ter pelo menos 6 caracteres.");
    if (pw.length > 200) return fail("Senha muito longa.");
    if (await tooMany(env, "s:" + ip, 10, 3600000)) return fail("Muitas tentativas. Espere alguns minutos e tente de novo.", 429);
    const reservedEmail = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
    if (username === ADMIN_USER || (reservedEmail && email === reservedEmail)) {
      await noteAttempt(env, "s:" + ip);
      return fail(username === ADMIN_USER ? "Esse nome de usuário já existe. Escolha outro." : "Esse e-mail já tem conta. Entre com ele.", 409);
    }
    if (await env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first())
      return fail("Esse nome de usuário já existe. Escolha outro.", 409);
    if (await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first())
      return fail("Esse e-mail já tem conta. Entre com ele.", 409);
    const id = crypto.randomUUID();
    const salt = rnd(16);
    await env.DB.prepare("INSERT INTO users(id,username,email,name,salt,hash,created_at,is_admin) VALUES(?,?,?,?,?,?,?,(SELECT COUNT(*) = 0 FROM users))")
      .bind(id, username, email, name || username, salt, await hashPw(pw, salt), now())
      .run();
    // a primeira conta do site vira o administrador principal
    await env.DB.prepare("INSERT OR IGNORE INTO docs(key,data) SELECT 'dono', json_quote(username) FROM users WHERE id = ? AND is_admin = 1").bind(id).run();
    await noteAttempt(env, "s:" + ip);
    const cookie = await startSession(env, id);
    const u = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
    return json({ user: pub(u) }, 200, { "set-cookie": cookie });
  }

  if (p === "/login" && m === "POST") {
    const b = await body(req);
    const id = String(b.id || "").trim().toLowerCase().slice(0, 120);
    const pw = String(b.password || "").slice(0, 200);
    const key = "l:" + ip + ":" + id;
    if (await tooMany(env, key, 8, 900000)) return fail("Muitas tentativas. Espere alguns minutos e tente de novo.", 429);
    const u = await env.DB.prepare(`SELECT * FROM users WHERE ${id.includes("@") ? "email" : "username"} = ?`).bind(id).first();
    const salt = u ? u.salt : "00000000000000000000000000000000";
    const h = await hashPw(pw, salt);
    if (!u || !same(h, u.hash)) {
      await noteAttempt(env, key);
      return fail("Usuário ou senha incorretos.", 401);
    }
    await env.DB.prepare("DELETE FROM attempts WHERE k = ?").bind(key).run();
    const cookie = await startSession(env, u.id);
    return json({ user: pub(u) }, 200, { "set-cookie": cookie });
  }

  if (p === "/logout" && m === "POST") {
    const u = await currentUser(req, env);
    if (u) await env.DB.prepare("DELETE FROM sessions WHERE th = ?").bind(u.th).run();
    return json({ ok: true }, 200, { "set-cookie": "bpm=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
  }

  if (p === "/username-available" && m === "GET") {
    const u = String(url.searchParams.get("u") || "").toLowerCase();
    if (!/^[a-z0-9_.]{3,20}$/.test(u) || u === ADMIN_USER) return json({ ok: false });
    const r = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(u).first();
    return json({ ok: !r });
  }

  if (p === "/authors" && m === "GET") {
    const list = String(url.searchParams.get("u") || "").split(",").map((x) => x.trim().toLowerCase()).filter((x) => /^[a-z0-9_.]{3,20}$/.test(x)).slice(0, 50);
    if (!list.length) return json({ rows: [] });
    const r = await env.DB.prepare(`SELECT username,name,photo FROM users WHERE username IN (${list.map(() => "?").join(",")})`).bind(...list).all();
    return json({ rows: r.results || [] });
  }

  /* --- leitura pública do conteúdo compartilhado --- */
  if (p === "/artists" && m === "GET") {
    const r = await env.DB.prepare(`SELECT username,data FROM users WHERE data LIKE '%"art":{%'`).all();
    const artists = (r.results || []).map((x) => {
      const a = (safeParse(x.data, {}) || {}).art;
      const s = (v) => (typeof v === "string" ? v : "");
      return a && s(a.n) ? { u: x.username, n: s(a.n), g: s(a.g), c: s(a.c), t: s(a.t), i: s(a.i), b: s(a.b), f: s(a.f), req: a.req ? 1 : 0 } : null;
    }).filter(Boolean);
    return json({ artists });
  }
  if (p === "/items" && m === "GET") {
    const r = await env.DB.prepare("SELECT kind,id,updated_at FROM items ORDER BY created_at ASC, id ASC").all();
    return json({ rows: r.results || [] });
  }
  if (p === "/items/get" && m === "POST") {
    const b = await body(req);
    const kind = String(b.kind || "");
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).slice(0, 50);
    if (!KINDS.has(kind) || !ids.length) return json({ rows: [] });
    const r = await env.DB.prepare(`SELECT kind,id,data,updated_at FROM items WHERE kind = ? AND id IN (${ids.map(() => "?").join(",")})`).bind(kind, ...ids).all();
    return json({ rows: (r.results || []).map((x) => ({ kind: x.kind, id: x.id, data: safeParse(x.data, null), updated_at: x.updated_at })).filter((x) => validItem(x.kind, x.data)) });
  }
  if (p === "/docs" && m === "GET") {
    const r = await env.DB.prepare("SELECT key,data FROM docs").all();
    const o = {};
    (r.results || []).forEach((x) => (o[x.key] = safeParse(x.data, null)));
    return json({ docs: o });
  }
  if (p === "/plays/totals" && m === "GET") {
    const r = await env.DB.prepare("SELECT c FROM plays").all();
    const t = {};
    (r.results || []).forEach((x) => {
      const c = safeParse(x.c, {});
      for (const k in c) if (k !== "_q") t[k] = (t[k] || 0) + (Number(c[k]) || 0);
    });
    return json({ totals: t });
  }

  /* --- daqui para baixo precisa estar logado --- */
  const user = await currentUser(req, env);
  if (!user) return fail("Faça login para continuar.", 401);
  const admin = !!user.is_admin;

  if (p === "/profile" && m === "POST") {
    const b = await body(req);
    const name = String(b.name || "").trim().slice(0, 60) || user.username;
    let photo = String(b.photo || "");
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)) photo = "";
    const obj = b.data && typeof b.data === "object" ? clean(b.data) : {};
    if (obj.art) {
      // foto só como imagem embutida; nome artístico não pode copiar outro
      if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(String(obj.art.f || ""))) obj.art.f = "";
      const nome = String(obj.art.n || "").trim().toLowerCase();
      const outros = await env.DB.prepare(`SELECT data FROM users WHERE id != ? AND data LIKE '%"art":{%'`).bind(user.id).all();
      if ((outros.results || []).some((x) => String(((safeParse(x.data, {}) || {}).art || {}).n || "").trim().toLowerCase() === nome)) return fail("Esse nome artístico já está em uso.", 409);
    }
    if (!admin && obj.art) {
      // quem não é admin não pode assumir um nome que já tem selo
      const nome = String(obj.art.n || "").trim().toLowerCase();
      const antigo = String(((safeParse(user.data, {}) || {}).art || {}).n || "").trim().toLowerCase();
      const d = await env.DB.prepare("SELECT data FROM docs WHERE key = 'ver'").first();
      const ver = (d && safeParse(d.data, [])) || [];
      if (nome !== antigo && ver.some((v) => String(v).trim().toLowerCase() === nome)) return fail("Esse nome artístico já está em uso.", 409);
    }
    const data = JSON.stringify(obj);
    if (photo.length > 600000) return fail("Foto muito grande.");
    if (data.length > 900000) return fail("Dados do perfil muito grandes.");
    await env.DB.prepare("UPDATE users SET name = ?, photo = ?, data = ? WHERE id = ?").bind(name, photo, data, user.id).run();
    return json({ ok: true });
  }

  if (p === "/artists/reject" && m === "POST") {
    if (!admin) return fail("Sem permissão.", 403);
    const b = await body(req);
    await env.DB.prepare("UPDATE users SET data = json_set(data, '$.art.req', 0) WHERE username = ?").bind(String(b.u || "")).run();
    return json({ ok: true });
  }

  if (p === "/password" && m === "POST") {
    const b = await body(req);
    const nw = String(b.new || "");
    if (nw.length < 6) return fail("A senha nova precisa ter pelo menos 6 caracteres.");
    if (nw.length > 200) return fail("Senha muito longa.");
    const chave = "p:" + user.id;
    if (await tooMany(env, chave, 8, 900000)) return fail("Muitas tentativas. Espere alguns minutos e tente de novo.", 429);
    if (!same(await hashPw(String(b.old || ""), user.salt), user.hash)) {
      await noteAttempt(env, chave);
      return fail("Senha atual incorreta.", 401);
    }
    const salt = rnd(16);
    await env.DB.prepare("UPDATE users SET salt = ?, hash = ? WHERE id = ?").bind(salt, await hashPw(nw, salt), user.id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND th != ?").bind(user.id, user.th).run();
    return json({ ok: true });
  }

  if (p === "/email" && m === "POST") {
    const b = await body(req);
    const email = String(b.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) return fail("Digite um e-mail válido.");
    const chave = "p:" + user.id;
    if (await tooMany(env, chave, 8, 900000)) return fail("Muitas tentativas. Espere alguns minutos e tente de novo.", 429);
    if (!same(await hashPw(String(b.password || ""), user.salt), user.hash)) {
      await noteAttempt(env, chave);
      return fail("Senha atual incorreta.", 401);
    }
    const ex = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    if (ex && ex.id !== user.id) return fail("Esse e-mail já tem conta.", 409);
    await env.DB.prepare("UPDATE users SET email = ? WHERE id = ?").bind(email, user.id).run();
    return json({ ok: true, email });
  }

  /* --- administradores: ver, adicionar e remover --- */
  if (p === "/admin/list" || p === "/admin/role") {
    if (!admin) return fail("Sem permissão.", 403);
    const mail = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
    const d = await env.DB.prepare("SELECT data FROM docs WHERE key = 'dono'").first();
    const dono = d ? safeParse(d.data, "") : "";
    const principal = (x) => x.username === dono || x.username === ADMIN_USER || (!!mail && x.email === mail);
    if (p === "/admin/list" && m === "GET") {
      const r = await env.DB.prepare("SELECT id,username,name,email FROM users WHERE is_admin = 1 ORDER BY created_at ASC").all();
      return json({ admins: (r.results || []).map((x) => ({ username: x.username, name: x.name, principal: principal(x), eu: x.id === user.id })) });
    }
    if (p === "/admin/role" && m === "POST") {
      const b = await body(req);
      const username = String(b.username || "").trim().toLowerCase().replace(/^@/, "");
      if (typeof b.admin !== "boolean") return fail("Pedido inválido.");
      const alvo = await env.DB.prepare("SELECT id,username,email,is_admin FROM users WHERE username = ?").bind(username).first();
      if (!alvo) return fail("Usuário não encontrado. A pessoa precisa criar a conta primeiro.", 404);
      if (!b.admin && principal(alvo)) return fail("O administrador principal não pode ser removido.", 403);
      if (!b.admin && alvo.id === user.id) return fail("Você não pode remover o seu próprio acesso.", 403);
      await env.DB.prepare("UPDATE users SET is_admin = ? WHERE id = ?").bind(b.admin ? 1 : 0, alvo.id).run();
      return json({ ok: true });
    }
  }

  if (p === "/admin/reset" && m === "POST") {
    if (!admin) return fail("Sem permissão.", 403);
    const b = await body(req);
    const username = String(b.username || "").trim().toLowerCase().replace(/^@/, "");
    const alvo = await env.DB.prepare("SELECT id, email, is_admin FROM users WHERE username = ?").bind(username).first();
    if (!alvo) return fail("Usuário não encontrado.", 404);
    if (alvo.is_admin) return fail("Para redefinir a senha de um administrador, remova antes o acesso dele.", 403);
    const nova = rnd(5);
    const salt = rnd(16);
    await env.DB.prepare("UPDATE users SET salt = ?, hash = ? WHERE id = ?").bind(salt, await hashPw(nova, salt), alvo.id).run();
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(alvo.id).run();
    // libera quem travou por errar a senha várias vezes
    for (const id of [username, alvo.email]) await env.DB.prepare("DELETE FROM attempts WHERE substr(k, 1, 2) = 'l:' AND substr(k, -?) = ?").bind(id.length + 1, ":" + id).run();
    return json({ password: nova });
  }

  if (p === "/items/upsert" && m === "POST") {
    const b = await body(req);
    const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 50);
    let saved = 0, novo = null, novoId = "";
    for (const r of rows) {
      const kind = String(r.kind || ""), id = String(r.id || "");
      if (!KINDS.has(kind) || !id || id.length > 200 || !validItem(kind, r.data)) continue;
      if (!admin && kind !== "us" && !(r.data && r.data.u === user.username)) continue;
      // quem não é admin não escolhe selo de administrador nem assina com o nome de outra pessoa
      if (!admin) {
        delete r.data.adm;
        if ("bn" in r.data) r.data.bn = user.name;
        if (kind === "fc" || kind === "pc" || kind === "pr") r.data.n = user.name;
      }
      const data = JSON.stringify(clean(r.data));
      const ex = await env.DB.prepare("SELECT owner FROM items WHERE kind = ? AND id = ?").bind(kind, id).first();
      if (ex) {
        if (!admin && ex.owner !== user.id) continue;
        await env.DB.prepare("UPDATE items SET data = ?, updated_at = ? WHERE kind = ? AND id = ?").bind(data, now(), kind, id).run();
      } else {
        await env.DB.prepare("INSERT INTO items(kind,id,data,owner,created_at,updated_at) VALUES(?,?,?,?,?,?)").bind(kind, id, data, user.id, now(), now()).run();
        if (admin && kind === "ut" && !r.data.d) { novo = r.data; novoId = id; }
      }
      saved++;
    }
    if (novo) {
      await anunciar(env, novo, novoId);
      if (ctx) ctx.waitUntil(enviarPendentes(env, url.origin).catch(console.error));
    }
    return json({ ok: true, saved });
  }
  if (p === "/items/delete" && m === "POST") {
    const b = await body(req);
    const kind = String(b.kind || ""), id = String(b.id || "");
    const ex = await env.DB.prepare("SELECT owner FROM items WHERE kind = ? AND id = ?").bind(kind, id).first();
    if (!ex) return json({ ok: true });
    if (!admin && ex.owner !== user.id) return fail("Sem permissão.", 403);
    await env.DB.prepare("DELETE FROM items WHERE kind = ? AND id = ?").bind(kind, id).run();
    return json({ ok: true });
  }

  if (p === "/docs" && m === "POST") {
    if (!admin) return fail("Só o administrador pode fazer isso.", 403);
    const b = await body(req);
    const key = String(b.key || "");
    if (!DOC_KEYS.has(key)) return fail("Chave inválida.");
    const data = JSON.stringify(b.data === undefined ? null : b.data);
    if (data.length > 900000) return fail("Dados muito grandes.");
    if (b.onlyIfMissing) await env.DB.prepare("INSERT OR IGNORE INTO docs(key,data) VALUES(?,?)").bind(key, data).run();
    else await env.DB.prepare("INSERT INTO docs(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data = excluded.data").bind(key, data).run();
    return json({ ok: true });
  }

  if (p === "/plays/mine" && m === "GET") {
    const r = await env.DB.prepare("SELECT c FROM plays WHERE user_id = ?").bind(user.id).first();
    return json({ c: r ? safeParse(r.c, {}) : {} });
  }
  if (p === "/plays" && m === "POST") {
    const b = await body(req);
    const enviado = b.c && typeof b.c === "object" ? b.c : {};
    if (JSON.stringify(enviado).length > 200000) return fail("Dados muito grandes.");
    const row = await env.DB.prepare("SELECT c, updated_at FROM plays WHERE user_id = ?").bind(user.id).first();
    const c = JSON.stringify(limitPlays(enviado, row ? safeParse(row.c, {}) : {}, row ? row.updated_at : 0));
    await env.DB.prepare("INSERT INTO plays(user_id,c,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET c = excluded.c, updated_at = excluded.updated_at").bind(user.id, c, now()).run();
    return json({ ok: true });
  }

  return fail("Não encontrado.", 404);
}

/* ---------- arquivos no KV ---------- */
async function media(req, env, rawKey, m) {
  const key = decodeURIComponent(rawKey);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(key)) return fail("Nome de arquivo inválido.");
  if (!env.MEDIA) return fail("Armazenamento de arquivos não configurado.", 500);
  const k = "m:" + key;

  if (m === "GET" || m === "HEAD") {
    const r = await env.MEDIA.getWithMetadata(k, { type: "arrayBuffer" });
    if (!r || !r.value) return new Response("Não encontrado", { status: 404 });
    const salvo = (r.metadata && r.metadata.type) || "";
    const seguro = MEDIA_OK.test(salvo);
    const h = {
      "content-type": seguro ? salvo : "application/octet-stream",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      ...(seguro ? {} : { "content-disposition": "attachment" }),
      "cache-control": "public, max-age=31536000, immutable",
      "content-length": String(r.value.byteLength),
    };
    return new Response(m === "HEAD" ? null : r.value, { headers: h });
  }

  const user = await currentUser(req, env);
  if (!user) return fail("Faça login para continuar.", 401);

  if (m === "PUT") {
    const exists = await env.MEDIA.getWithMetadata(k, { type: "stream" });
    if (exists && exists.value) {
      try { await exists.value.cancel(); } catch (e) {}
      return json({ ok: true, exists: true });
    }
    if (!user.is_admin) {
      if (await tooMany(env, "u:" + user.id, 120, 3600000)) return fail("Muitos envios. Tente de novo mais tarde.", 429);
      await noteAttempt(env, "u:" + user.id);
    }
    const len = Number(req.headers.get("content-length") || 0);
    if (len > MAX_MEDIA) return fail("Arquivo maior que 24 MB.", 413);
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX_MEDIA) return fail("Arquivo maior que 24 MB.", 413);
    const type = (req.headers.get("content-type") || "application/octet-stream").slice(0, 100);
    if (!MEDIA_OK.test(type)) return fail("Tipo de arquivo não permitido.", 415);
    await env.MEDIA.put(k, buf, { metadata: { owner: user.id, type } });
    return json({ ok: true });
  }

  if (m === "DELETE") {
    const r = await env.MEDIA.getWithMetadata(k, { type: "stream" });
    if (!r || !r.value) return json({ ok: true });
    try { await r.value.cancel(); } catch (e) {}
    if (!user.is_admin && !(r.metadata && r.metadata.owner === user.id)) return fail("Sem permissão.", 403);
    await env.MEDIA.delete(k);
    return json({ ok: true });
  }
  return fail("Método não permitido.", 405);
}

/* ---------- prévia de link (título e capa) para WhatsApp, Facebook, X, Telegram ---------- */
async function musicaPrev(req, env, origin, m) {
  if (!/^t\d+$/.test(m || "")) return null;
  const u = new URL(origin + "/api/items/get");
  const r = await route(
    new Request(u, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bpm": "1", origin },
      body: JSON.stringify({ kind: "ut", ids: [m.slice(1)] }),
    }),
    env,
    u
  );
  if (!r.ok) return null;
  const j = await r.json();
  return (j.rows && j.rows[0] && j.rows[0].data) || null;
}
const escH = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function paginaOuCapa(req, env, url) {
  const m = url.searchParams.get("m");

  // /capa?m=... entrega a capa como imagem
  if (url.pathname === "/capa") {
    const d = await musicaPrev(req, env, url.origin, m).catch(() => null);
    const c = d && (d.ch ? "/api/media/" + d.ch : d.c);
    if (!c) return new Response("Sem capa", { status: 404 });
    const b64 = /^data:(image\/[\w+.-]+);base64,(.*)$/.exec(c);
    if (b64)
      return new Response(Uint8Array.from(atob(b64[2]), (x) => x.charCodeAt(0)), {
        headers: { "content-type": b64[1], "cache-control": "public, max-age=3600" },
      });
    const img = await fetch(new URL(c, url.origin));
    const h = new Headers(img.headers);
    if (!/^image\//.test(h.get("content-type") || "")) h.set("content-type", "image/jpeg");
    return new Response(img.body, { status: img.status, headers: h });
  }

  const res = await env.ASSETS.fetch(req);
  if (!m || !(res.headers.get("content-type") || "").includes("text/html")) return res;
  const d = await musicaPrev(req, env, url.origin, m).catch(() => null);
  if (!d) return res;

  const titulo = escH(d.t + " – " + d.a);
  const img = escH(url.origin + "/capa?m=" + encodeURIComponent(m));
  const tags = `
<meta property="og:type" content="music.song">
<meta property="og:site_name" content="Bota pra Moer">
<meta property="og:title" content="${titulo}">
<meta property="og:description" content="Ouça na Bota pra Moer">
<meta property="og:url" content="${escH(url.href)}">
<meta property="og:image" content="${img}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${img}">`;
  const html = (await res.text()).replace('<meta charset="utf-8">', (x) => x + tags);
  const h = new Headers(res.headers);
  h.delete("content-length");
  h.delete("etag");
  return new Response(html, { status: res.status, headers: h });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        if (!env.DB) return fail("Banco de dados não configurado.", 500);
        return await route(req, env, url, ctx);
      } catch (e) {
        console.error(e);
        return fail("Erro no servidor. Tente de novo em instantes.", 500);
      }
    }
    try {
      if (env.DB && (url.pathname === "/capa" || url.searchParams.has("m"))) return await paginaOuCapa(req, env, url);
    } catch (e) {
      console.error(e);
    }
    return env.ASSETS.fetch(req);
  },
};
