// Hors ligne : la copie gardée s'affiche tout de suite, la version en ligne la remplace pour la fois suivante.
const C='todo-app-4',F=["./", "index.html", "cloud.js", "firebase-config.js", "vendor/firebase.js", "manifest.webmanifest", "icons/180.png", "icons/192.png", "icons/512.png", "fonts/figtree-latin-400.woff2", "fonts/figtree-latin-600.woff2", "fonts/gabarito-latin-700.woff2", "fonts/gabarito-latin-800.woff2"];
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(F.map(u=>new Request(u,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('todo-app-')&&x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET'||new URL(r.url).origin!==location.origin)return;
 e.respondWith(caches.open(C).then(async c=>{const key=r.mode==='navigate'?'./':r,hit=await c.match(key,{ignoreSearch:true});
  const net=fetch(r.url,{cache:'no-cache'}).then(x=>{if(x.ok&&!x.redirected&&x.type==='basic')return c.put(key,x.clone()).then(()=>x);return x});
  if(hit){e.waitUntil(net.catch(()=>{}));return hit}return net}))});
