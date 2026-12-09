// API de Julitas Farm — Cloudflare Pages Functions + D1
// Rutas:
//   POST /api/login            {password}            -> cookie de sesión
//   POST /api/logout
//   GET  /api/me
//   POST /api/password         {current,next}
//   GET  /api/state                                   (sesión)
//   PUT  /api/state            {data,base}            (sesión)
//   POST /api/lead             pedido desde la página (público)
//   GET  /api/leads                                   (sesión)
//   PATCH /api/leads/:id       {status}               (sesión)
//   POST /api/hit              {ev,ref}               estadísticas (público)
//   GET  /api/stats                                   (sesión)
//   POST /api/sensor           {device,temp,hum,nh3}  (cabecera X-Key)
//   GET  /api/sensor                                  (sesión)

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, updated INTEGER)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, exp INTEGER)`,
  `CREATE TABLE IF NOT EXISTS leads (id INTEGER PRIMARY KEY AUTOINCREMENT, created INTEGER, name TEXT, phone TEXT, town TEXT, product TEXT, qty TEXT, when_txt TEXT, notes TEXT, ref TEXT, status TEXT DEFAULT 'nuevo')`,
  `CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, ev TEXT, ref TEXT, day TEXT)`,
  `CREATE TABLE IF NOT EXISTS readings (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, device TEXT, temp REAL, hum REAL, nh3 REAL)`,
  `CREATE TABLE IF NOT EXISTS throttle (k TEXT PRIMARY KEY, n INTEGER, since INTEGER)`,
];
let ready = false;
async function migrate(db) {
  if (ready) return;
  await db.batch(SCHEMA.map((q) => db.prepare(q)));
  ready = true;
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const now = () => Date.now();
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rand = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function pbkdf2(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return hex(bits);
}
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function kvGet(db, k) {
  const r = await db.prepare('SELECT v, updated FROM kv WHERE k=?').bind(k).first();
  return r || null;
}
async function kvSet(db, k, v) {
  const t = now();
  await db.prepare('INSERT INTO kv (k,v,updated) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated=excluded.updated').bind(k, v, t).run();
  return t;
}
async function throttle(db, key, max, windowMs) {
  const r = await db.prepare('SELECT n, since FROM throttle WHERE k=?').bind(key).first();
  const t = now();
  if (!r || t - r.since > windowMs) {
    await db.prepare('INSERT INTO throttle (k,n,since) VALUES (?,1,?) ON CONFLICT(k) DO UPDATE SET n=1, since=excluded.since').bind(key, t).run();
    return true;
  }
  if (r.n >= max) return false;
  await db.prepare('UPDATE throttle SET n=n+1 WHERE k=?').bind(key).run();
  return true;
}
function cookie(req, name) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : null;
}
async function session(db, req) {
  const t = cookie(req, 'jf_sid');
  if (!t) return false;
  const r = await db.prepare('SELECT exp FROM sessions WHERE token=?').bind(t).first();
  return !!(r && r.exp > now());
}
async function checkPassword(db, env, pw) {
  const stored = await kvGet(db, 'pw');
  if (stored) {
    const { salt, hash } = JSON.parse(stored.v);
    return safeEq(await pbkdf2(pw, salt), hash);
  }
  if (!env.ADMIN_PASSWORD) return null; // sin configurar
  return safeEq(pw, String(env.ADMIN_PASSWORD));
}
const clean = (v, n = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

export async function onRequest(ctx) {
  const { request: req, env, params } = ctx;
  const db = env.DB;
  if (!db) return json({ error: 'Falta la base de datos (binding DB). Corre setup.sh.' }, 500);
  await migrate(db);
  const path = '/' + [].concat(params.path || []).join('/');
  const method = req.method;
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  const body = async () => { try { return await req.json(); } catch { return {}; } };

  // ---------- públicas ----------
  if (path === '/login' && method === 'POST') {
    if (!(await throttle(db, 'login:' + ip, 8, 15 * 60e3))) return json({ error: 'Demasiados intentos. Espera 15 minutos.' }, 429);
    const { password } = await body();
    const ok = await checkPassword(db, env, clean(password, 100));
    if (ok === null) return json({ error: 'Falta configurar la contraseña (ADMIN_PASSWORD).' }, 500);
    if (!ok) return json({ error: 'Contraseña incorrecta' }, 401);
    const token = rand();
    const days = 30;
    await db.prepare('INSERT INTO sessions (token, exp) VALUES (?,?)').bind(token, now() + days * 864e5).run();
    await db.prepare('DELETE FROM sessions WHERE exp < ?').bind(now()).run();
    return json({ ok: true }, 200, { 'set-cookie': `jf_sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${days * 86400}` });
  }
  if (path === '/logout' && method === 'POST') {
    const t = cookie(req, 'jf_sid');
    if (t) await db.prepare('DELETE FROM sessions WHERE token=?').bind(t).run();
    return json({ ok: true }, 200, { 'set-cookie': 'jf_sid=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
  }
  if (path === '/lead' && method === 'POST') {
    if (!(await throttle(db, 'lead:' + ip, 6, 60 * 60e3))) return json({ error: 'Demasiados pedidos seguidos' }, 429);
    const b = await body();
    if (b.website) return json({ ok: true }); // trampa para robots
    const name = clean(b.name, 80);
    if (!name) return json({ error: 'Falta el nombre' }, 400);
    await db.prepare('INSERT INTO leads (created,name,phone,town,product,qty,when_txt,notes,ref) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(now(), name, clean(b.phone, 30), clean(b.town, 80), clean(b.product, 80), clean(b.qty, 20), clean(b.when, 30), clean(b.notes, 600), clean(b.ref, 20)).run();
    await db.prepare('INSERT INTO events (ts,ev,ref,day) VALUES (?,?,?,?)').bind(now(), 'pedido', clean(b.ref, 20), new Date().toISOString().slice(0, 10)).run();
    return json({ ok: true });
  }
  if (path === '/hit' && method === 'POST') {
    if (!(await throttle(db, 'hit:' + ip, 60, 10 * 60e3))) return json({ ok: true });
    const b = await body();
    const ev = ['visita', 'whatsapp', 'cotizar', 'catalogo'].includes(b.ev) ? b.ev : null;
    if (ev) await db.prepare('INSERT INTO events (ts,ev,ref,day) VALUES (?,?,?,?)').bind(now(), ev, clean(b.ref, 20), new Date().toISOString().slice(0, 10)).run();
    return json({ ok: true });
  }
  if (path === '/sensor' && method === 'POST') {
    const key = req.headers.get('x-key');
    if (!env.SENSOR_KEY || !safeEq(key || '', String(env.SENSOR_KEY))) return json({ error: 'Clave de sensor inválida' }, 401);
    const b = await body();
    const n = (x) => (x === undefined || x === null || isNaN(+x) ? null : +x);
    await db.prepare('INSERT INTO readings (ts,device,temp,hum,nh3) VALUES (?,?,?,?,?)').bind(now(), clean(b.device || 'galpon', 40), n(b.temp), n(b.hum), n(b.nh3)).run();
    await db.prepare('DELETE FROM readings WHERE ts < ?').bind(now() - 60 * 864e5).run();
    return json({ ok: true });
  }

  // ---------- privadas ----------
  if (!(await session(db, req))) return json({ error: 'Sesión vencida' }, 401);

  if (path === '/me') return json({ ok: true });
  if (path === '/password' && method === 'POST') {
    const { current, next } = await body();
    if (!(await checkPassword(db, env, clean(current, 100)))) return json({ error: 'La contraseña actual no coincide' }, 401);
    const nx = clean(next, 100);
    if (nx.length < 6) return json({ error: 'Mínimo 6 caracteres' }, 400);
    const salt = rand(16);
    await kvSet(db, 'pw', JSON.stringify({ salt, hash: await pbkdf2(nx, salt) }));
    return json({ ok: true });
  }
  if (path === '/state' && method === 'GET') {
    const r = await kvGet(db, 'state');
    return json({ data: r ? JSON.parse(r.v) : null, updated: r ? r.updated : 0 });
  }
  if (path === '/state' && method === 'PUT') {
    const { data, base } = await body();
    if (!data || typeof data !== 'object') return json({ error: 'Datos inválidos' }, 400);
    const raw = JSON.stringify(data);
    if (raw.length > 900000) return json({ error: 'Datos demasiado grandes' }, 413);
    const cur = await kvGet(db, 'state');
    if (cur && base && cur.updated > base) {
      await kvSet(db, 'state_prev', cur.v); // respaldo de la versión que se reemplaza
    }
    const updated = await kvSet(db, 'state', raw);
    return json({ ok: true, updated, conflict: !!(cur && base && cur.updated > base) });
  }
  if (path === '/leads' && method === 'GET') {
    const { results } = await db.prepare('SELECT * FROM leads ORDER BY created DESC LIMIT 200').all();
    return json({ leads: results });
  }
  const lm = path.match(/^\/leads\/(\d+)$/);
  if (lm && method === 'PATCH') {
    const { status } = await body();
    const st = ['nuevo', 'contactado', 'reservado', 'cerrado', 'descartado'].includes(status) ? status : 'nuevo';
    await db.prepare('UPDATE leads SET status=? WHERE id=?').bind(st, +lm[1]).run();
    return json({ ok: true });
  }
  if (path === '/stats' && method === 'GET') {
    const since = now() - 30 * 864e5;
    const { results: byDay } = await db.prepare('SELECT day, ev, COUNT(*) n FROM events WHERE ts > ? GROUP BY day, ev ORDER BY day').bind(since).all();
    const { results: refs } = await db.prepare("SELECT ref, ev, COUNT(*) n, MAX(ts) last FROM events WHERE ref <> '' AND ts > ? GROUP BY ref, ev").bind(now() - 120 * 864e5).all();
    return json({ byDay, refs });
  }
  if (path === '/sensor' && method === 'GET') {
    const { results } = await db.prepare('SELECT ts, device, temp, hum, nh3 FROM readings WHERE ts > ? ORDER BY ts').bind(now() - 864e5).all();
    return json({ readings: results });
  }
  return json({ error: 'No encontrado' }, 404);
}
