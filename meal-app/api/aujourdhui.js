// Fonction Vercel : renvoie les repas du jour et de demain en JSON (pour Home Assistant).
// Aucune dépendance. Elle se connecte à Firebase avec un compte de l'app (variables Vercel).
const API_KEY = "AIzaSyAcYzbUmjuDvxTKsv4ASytStx3brV4zLvM";
const PROJECT = "repas-duarte";

let cache = { idToken: null, uid: null, exp: 0 };

async function login() {
  if (cache.idToken && Date.now() < cache.exp) return cache;
  const r = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: process.env.FIREBASE_EMAIL,
        password: process.env.FIREBASE_PASSWORD,
        returnSecureToken: true,
      }),
    }
  );
  const j = await r.json();
  if (!r.ok) throw new Error("Connexion Firebase refusée : " + (j.error?.message || r.status));
  cache = { idToken: j.idToken, uid: j.localId, exp: Date.now() + 50 * 60 * 1000 };
  return cache;
}

// Décodage du format « typé » de l'API REST Firestore
function dec(v) {
  if (v == null) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(dec);
  if ("mapValue" in v) {
    const o = {};
    for (const [k, x] of Object.entries(v.mapValue.fields || {})) o[k] = dec(x);
    return o;
  }
  return null;
}

// Date « France » (Europe/Paris), indépendante du fuseau du serveur
function parisDate(offsetDays = 0) {
  const base = new Date(Date.now() + offsetDays * 86400000);
  const key = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" }).format(base); // YYYY-MM-DD
  const weekday = new Date(key + "T12:00:00Z").getUTCDay();
  return { key, weekday };
}

function normalizeSlot(s) {
  if (!s) return { hidden: false, recipeIds: [], freezerIds: [] };
  return {
    hidden: !!s.hidden,
    recipeIds: s.recipeIds || (s.recipeId ? [s.recipeId] : []),
    freezerIds: s.freezerIds || [],
  };
}

function describe(day, meal, data) {
  const planning = data.planning || {};
  const routine = data.routine || {};
  const override = planning[day.key]?.[meal];
  const slot = normalizeSlot(override !== undefined ? override : routine[day.weekday]?.[meal]);
  if (slot.hidden) return "Absent";
  const names = [];
  for (const id of slot.recipeIds) {
    const r = (data.recipes || []).find((x) => x.id === id);
    if (r) names.push(r.name);
  }
  for (const id of slot.freezerIds) {
    const f = (data.freezer || []).find((x) => x.id === id);
    if (f) names.push("❄️ " + f.name);
  }
  return names.length ? names.join(", ") : "—";
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const expected = process.env.HA_TOKEN;
  if (!expected || req.query.token !== expected) {
    return res.status(401).json({ erreur: "Accès refusé" });
  }
  try {
    const { idToken, uid } = await login();
    const r = await fetch(
      `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/mealApp/${uid}`,
      { headers: { Authorization: `Bearer ${idToken}` } }
    );
    if (r.status === 404) return res.status(200).json({ texte: "Aucune donnée" });
    const doc = await r.json();
    if (!r.ok) throw new Error("Lecture Firestore : " + (doc.error?.message || r.status));
    const data = {};
    for (const [k, v] of Object.entries(doc.fields || {})) data[k] = dec(v);

    const auj = parisDate(0);
    const dem = parisDate(1);
    const out = {
      date: auj.key,
      midi: describe(auj, "midi", data),
      soir: describe(auj, "soir", data),
      demain_midi: describe(dem, "midi", data),
      demain_soir: describe(dem, "soir", data),
    };
    out.texte = `🍽️ Midi : ${out.midi} · Soir : ${out.soir}\nDemain midi : ${out.demain_midi}`;
    return res.status(200).json(out);
  } catch (e) {
    cache = { idToken: null, uid: null, exp: 0 };
    return res.status(500).json({ erreur: String(e.message || e) });
  }
}
