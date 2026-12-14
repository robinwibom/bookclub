// A tiny stand-in for Supabase (auth + PostgREST) in front of a local Postgres that holds the
// baseline schema. Only what the Next Read page asks for is supported.
const { Pool } = require("pg");
const crypto = require("crypto");

const pool = new Pool({ host: process.env.NR_PGHOST || "/tmp/nr-demo", port: +(process.env.NR_PGPORT || 5544), user: "postgres", database: process.env.NR_PGDATABASE || "nr", max: 4 });
pool.on("connect", (c) => c.query("set search_path = public, extensions"));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function makeSession(userId) {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + 60 * 60 * 24 * 365;
  const payload = { sub: userId, role: "authenticated", aud: "authenticated", exp, iat: now, is_anonymous: true };
  const access_token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.${crypto.randomBytes(16).toString("base64url")}`;
  return {
    access_token, token_type: "bearer", expires_in: exp - now, expires_at: exp,
    refresh_token: `r-${userId}`,
    user: { id: userId, aud: "authenticated", role: "authenticated", is_anonymous: true, app_metadata: { provider: "anonymous" }, user_metadata: {}, created_at: new Date().toISOString() },
  };
}
function claimsFrom(headers) {
  const m = /^Bearer (.+)$/i.exec(headers.authorization || "");
  if (!m) return { role: "anon" };
  try { return JSON.parse(Buffer.from(m[1].split(".")[1], "base64url").toString()); } catch { return { role: "anon" }; }
}

const fnCache = new Map();
async function fnInfo(name) {
  if (fnCache.has(name)) return fnCache.get(name);
  const { rows } = await pool.query(
    `select p.proargnames names, p.proargtypes::oid[] types, p.proretset retset, t.typtype rettype_kind, t.typname rettype
       from pg_proc p join pg_type t on t.oid = p.prorettype
      where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [name]);
  if (!rows.length) { fnCache.set(name, null); return null; }
  const typeNames = (await pool.query(`select oid, format_type(oid, null) n from pg_type where oid = any($1::oid[])`, [rows[0].types])).rows;
  const byOid = Object.fromEntries(typeNames.map((r) => [r.oid, r.n]));
  const info = { ...rows[0], typeOf: Object.fromEntries((rows[0].names || []).slice(0, rows[0].types.length).map((n, i) => [n, byOid[rows[0].types[i]]])) };
  fnCache.set(name, info);
  return info;
}

async function inTx(claims, fn) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`set local role ${claims.role === "authenticated" ? "authenticated" : "anon"}`);
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; }
  finally { c.release(); }
}

function pgError(e) {
  const status = e.code === "42501" ? 403 : e.code === "42883" ? 404 : 400;
  return { status, body: { code: e.code, message: e.message, details: e.detail || null, hint: e.hint || null } };
}

const ident = (s) => { if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error("bad identifier " + s); return `"${s}"`; };

async function rpc(name, body, claims) {
  const info = await fnInfo(name);
  if (!info) return { status: 404, body: { code: "PGRST202", message: `no function ${name}` } };
  const keys = Object.keys(body || {});
  const args = keys.map((k, i) => `${ident(k)} => $${i + 1}::${info.typeOf[k] || "text"}`).join(", ");
  // A JSON array for an array argument (set_ranking's uuid[]) becomes Postgres's {a,b} text; other objects stay JSON.
  const vals = keys.map((k) => {
    const v = body[k];
    if (Array.isArray(v) && /\[\]$/.test(info.typeOf[k] || "")) return `{${v.map((x) => JSON.stringify(String(x))).join(",")}}`;
    return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
  });
  try {
    return await inTx(claims, async (c) => {
      const composite = info.rettype_kind === "c" || info.rettype === "record";
      if (info.retset || composite) {
        const r = await c.query(`select * from public.${ident(name)}(${args})`, vals);
        return { status: 200, body: info.retset ? r.rows : r.rows[0] ?? null };
      }
      const r = await c.query(`select public.${ident(name)}(${args}) as r`, vals);
      return { status: 200, body: r.rows[0].r ?? null };
    });
  } catch (e) { return pgError(e); }
}

async function select(table, qs, claims, headers) {
  const cols = (qs.get("select") || "*").split(",").map((s) => s.trim());
  const sel = cols.map((c) => (c === "*" ? "*" : ident(c))).join(", ");
  const where = []; const vals = [];
  for (const [k, v] of qs.entries()) {
    if (["select", "order", "limit", "offset"].includes(k)) continue;
    const m = /^(eq|neq|is|in|gt|gte|lt|lte)\.(.*)$/.exec(v);
    if (!m) continue;
    const [, op, arg] = m;
    if (op === "is") where.push(`${ident(k)} is ${arg === "null" ? "null" : arg}`);
    else if (op === "in") { vals.push(arg.replace(/^\(|\)$/g, "").split(",")); where.push(`${ident(k)}::text = any($${vals.length})`); }
    else { vals.push(arg); where.push(`${ident(k)}::text ${{ eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" }[op]} $${vals.length}`); }
  }
  const order = qs.get("order") ? " order by " + qs.get("order").split(",").map((o) => { const [c, d] = o.split("."); return `${ident(c)} ${d === "desc" ? "desc" : "asc"}`; }).join(", ") : "";
  let limit = qs.get("limit"), offset = qs.get("offset");
  const range = /^(\d+)-(\d+)$/.exec(headers.range || "");
  if (range) { offset = range[1]; limit = +range[2] - +range[1] + 1; }
  const tail = `${limit ? ` limit ${+limit}` : ""}${offset ? ` offset ${+offset}` : ""}`;
  try {
    return await inTx(claims, async (c) => {
      const r = await c.query(`select ${sel} from public.${ident(table)}${where.length ? " where " + where.join(" and ") : ""}${order}${tail}`, vals);
      if (/vnd\.pgrst\.object/.test(headers.accept || "")) {
        return r.rows.length === 1 ? { status: 200, body: r.rows[0] } : { status: 406, body: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } };
      }
      return { status: 200, body: r.rows };
    });
  } catch (e) { return pgError(e); }
}

// PATCH with eq filters: enough for the page's own updates (removing a book sets deleted_at).
async function update(table, qs, body, claims) {
  const sets = []; const vals = [];
  for (const [k, v] of Object.entries(body || {})) { vals.push(v); sets.push(`${ident(k)} = $${vals.length}`); }
  const where = [];
  for (const [k, v] of qs.entries()) {
    const m = /^eq\.(.*)$/.exec(v);
    if (m) { vals.push(m[1]); where.push(`${ident(k)}::text = $${vals.length}`); }
  }
  if (!sets.length || !where.length) return { status: 400, body: { message: "demo shim: PATCH needs a body and an eq filter" } };
  try {
    return await inTx(claims, async (c) => {
      const r = await c.query(`update public.${ident(table)} set ${sets.join(", ")} where ${where.join(" and ")}`, vals);
      return { status: r.rowCount ? 204 : 200, body: null };
    });
  } catch (e) { return pgError(e); }
}

// One request in, one answer out: { status, body }.
async function handle({ method, url, headers, body }) {
  const u = new URL(url);
  const claims = claimsFrom(headers);
  if (u.pathname === "/auth/v1/signup") {
    const { rows } = await pool.query("insert into auth.users (is_anonymous) values (true) returning id");
    return { status: 200, body: makeSession(rows[0].id) };
  }
  if (u.pathname === "/auth/v1/token") {
    const rt = JSON.parse(body || "{}").refresh_token || "";
    return { status: 200, body: makeSession(rt.replace(/^r-/, "")) };
  }
  if (u.pathname === "/auth/v1/user") return { status: 200, body: makeSession(claims.sub).user };
  if (u.pathname === "/auth/v1/logout") return { status: 204, body: null };
  const rp = /^\/rest\/v1\/rpc\/([a-z0-9_]+)$/.exec(u.pathname);
  if (rp) return rpc(rp[1], body ? JSON.parse(body) : {}, claims);
  const tb = /^\/rest\/v1\/([a-z0-9_]+)$/.exec(u.pathname);
  if (tb && method === "GET") return select(tb[1], u.searchParams, claims, headers);
  if (tb && method === "PATCH") return update(tb[1], u.searchParams, body ? JSON.parse(body) : {}, claims);
  if (u.pathname.startsWith("/storage/")) return { status: 404, body: { message: "no storage in the demo" } };
  return { status: 501, body: { message: `demo shim: ${method} ${u.pathname}` } };
}

module.exports = { handle, pool, makeSession };
