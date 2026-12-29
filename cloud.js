// Synchronisation Firebase : compte, tâches privées, listes partagées. Chargé seulement si un compte est utilisé.
import cfg from './firebase-config.js';
import * as F from './vendor/firebase.js';

const app = F.initializeApp(cfg);
const auth = F.initializeAuth(app, { persistence: [F.indexedDBLocalPersistence, F.browserLocalPersistence] });
auth.languageCode = 'fr';
if (cfg.authEmulator) F.connectAuthEmulator(auth, cfg.authEmulator, { disableWarnings: true });
const fs = F.initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });

const taskRef = (uid, id) => F.doc(fs, 'users', uid, 'tasks', id), taskCol = uid => F.collection(fs, 'users', uid, 'tasks');
const listRef = id => F.doc(fs, 'lists', id), itemRef = (l, id) => F.doc(fs, 'lists', l, 'items', id), itemCol = l => F.collection(fs, 'lists', l, 'items');
const myLists = mail => F.query(F.collection(fs, 'lists'), F.where('who', 'array-contains', mail));
const byId = s => Object.fromEntries(s.docs.map(d => [d.id, d.data()]));

/* compte */
export async function me() { await auth.authStateReady(); return auth.currentUser; }
export const signIn = async (m, p) => (await F.signInWithEmailAndPassword(auth, m, p)).user;
export const signUp = async (m, p) => { const u = (await F.createUserWithEmailAndPassword(auth, m, p)).user; await F.sendEmailVerification(u); return u; };
export const resend = () => F.sendEmailVerification(auth.currentUser);
export const forgot = m => F.sendPasswordResetEmail(auth, m);
export async function confirmed() { const u = auth.currentUser; await u.reload(); if (u.emailVerified) await u.getIdToken(true); return u.emailVerified; }
export const drop = () => F.signOut(auth);
/* renvoie false si des modifications attendent encore le réseau */
export async function leaveAccount() {
  const sent = await Promise.race([F.waitForPendingWrites(fs).then(() => true), new Promise(r => setTimeout(r, 5000, false))]);
  if (!sent) return false;
  await F.signOut(auth);
  await F.terminate(fs); await F.clearIndexedDbPersistence(fs).catch(() => {});
  return true;
}

/* premier passage sur un appareil : envoie ce qui n'existe pas encore sur le compte, n'écrase rien */
export async function transfer(user, local) {
  const { uid, email } = user, jobs = [], n = { tasks: 0, lists: 0 };
  const [t, l] = await Promise.all([F.getDocsFromServer(taskCol(uid)), F.getDocsFromServer(myLists(email))]);
  const tasks = byId(t), lists = byId(l);
  for (const [id, v] of Object.entries(local.tasks || {})) if (!tasks[id]) { jobs.push(F.setDoc(taskRef(uid, id), v)); n.tasks++; }
  for (const [id, v] of Object.entries(local.lists || {})) {
    let had = {};
    if (lists[id]) had = byId(await F.getDocsFromServer(itemCol(id)));
    else { await F.setDoc(listRef(id), { ...v, owner: uid, who: [email] }); n.lists++; }
    for (const [i, x] of Object.entries(local.items || {})) if (x.l === id && !had[i]) jobs.push(F.setDoc(itemRef(id, i), x));
  }
  await Promise.all(jobs);
  return n;
}

/* même interface que le stockage local */
export function open(user, note) {
  const { uid, email } = user, raw = { tasks: {}, lists: {}, items: {} }, ready = {}, subs = {}, stop = {};
  const data = k => k === 'items' ? Object.assign({}, ...Object.values(raw.items)) : raw[k];
  const tell = k => { const docs = Object.entries(data(k)).map(([id, v]) => ({ id, exists: true, data: () => v })); (subs[k] || []).forEach(f => f({ docs, size: docs.length, metadata: { fromCache: !ready[k] } })); };
  const bad = e => note(e?.code === 'permission-denied' ? "Modification refusée : tu n'as peut-être plus accès à cette liste." : e?.code === 'resource-exhausted' ? "Le quota gratuit du jour est atteint. Tes modifications partiront demain." : "La synchronisation a un souci. Tes modifications sont gardées ici et repartiront plus tard.");
  const go = p => { p.catch(bad); return Promise.resolve(); };
  const fresh = s => !s.metadata.fromCache || !navigator.onLine;
  const fatal = e => { note(e?.code === 'permission-denied' ? "Accès refusé par Firebase : les règles ne sont peut-être pas publiées." : 'La synchronisation est coupée. Rouvre l’app pour continuer.'); };

  F.onSnapshot(taskCol(uid), { includeMetadataChanges: true }, s => { raw.tasks = byId(s); if (fresh(s)) ready.tasks = 1; tell('tasks'); }, fatal);
  /* une liste tout juste créée peut être refusée le temps d'arriver au serveur : on réessaie */
  const watch = (l, n = 0) => { stop[l] = F.onSnapshot(itemCol(l), s => { raw.items[l] = byId(s); tell('items'); }, () => { stop[l] = () => {}; setTimeout(() => { if (raw.lists[l] && stop[l]) watch(l, Math.min(n + 1, 6)); }, 400 * 2 ** n); }); };
  F.onSnapshot(myLists(email), { includeMetadataChanges: true }, s => {
    raw.lists = byId(s); if (fresh(s)) ready.lists = ready.items = 1;
    for (const l in raw.lists) if (!stop[l]) watch(l);
    for (const l in stop) if (!raw.lists[l]) { stop[l](); delete stop[l]; delete raw.items[l]; }
    tell('lists'); tell('items');
  }, fatal);
  const offline = () => { for (const k in raw) if (!ready[k]) { ready[k] = 1; tell(k); } };
  addEventListener('offline', offline);

  const home = id => Object.keys(raw.items).find(l => raw.items[l][id]);
  const put = {
    tasks: (id, v) => { raw.tasks[id] = v; return go(F.setDoc(taskRef(uid, id), v)); },
    lists: (id, v) => {
      const cur = raw.lists[id], mine = v.owner === uid && v.who?.includes(email);
      const x = { ...v, owner: cur ? cur.owner : uid, who: cur ? (v.owner === cur.owner && v.who) || cur.who : mine ? v.who : [email] };
      raw.lists[id] = x; return go(F.setDoc(listRef(id), x));
    },
    items: (id, v) => {
      const was = home(id); if (!v.l) return Promise.resolve();
      if (was && was !== v.l) { delete raw.items[was][id]; go(F.deleteDoc(itemRef(was, id))); }
      (raw.items[v.l] ??= {})[id] = v; return go(F.setDoc(itemRef(v.l, id), v));
    },
  };
  const del = {
    tasks: id => { delete raw.tasks[id]; return go(F.deleteDoc(taskRef(uid, id))); },
    lists: id => { delete raw.lists[id]; return go(F.deleteDoc(listRef(id))); },
    items: id => { const l = home(id); if (!l) return Promise.resolve(); delete raw.items[l][id]; return go(F.deleteDoc(itemRef(l, id))); },
  };
  return {
    cloud: true, uid, mail: email,
    doc(p) { const [k, id] = p.split('/'); return { set: async v => { await put[k](id, v); }, delete: async () => { await del[k](id); } }; },
    collection: k => ({ onSnapshot(f) { (subs[k] ??= []).push(f); if (ready[k] || Object.keys(data(k)).length) tell(k); } }),
    leave(id) { const c = raw.lists[id]; if (c) go(F.setDoc(listRef(id), { ...c, who: c.who.filter(m => m !== email) })); },
  };
}
