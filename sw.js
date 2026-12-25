/* Valle Aventura — service worker.
   Solo existe para que el panel se instale como app y abra aunque haya mala
   señal. NO cachea datos: precios y bloqueos se piden siempre a la red, porque
   un precio viejo servido desde caché es peor que un error.

   Estrategia: red primero con tope de 3 s, caché como respaldo. Al revés
   —caché primero— el teléfono seguiría abriendo la versión vieja después de
   cada despliegue, que es exactamente el problema que ya apareció en Inmersia. */

const CACHE = "valle-panel-v54";
const SHELL = [
  "./index.html", "./tokens.css", "./styles.css", "./app.js",
  "./luces.js", "./menu.js", "./pallet.js", "./pallet.css", "./config.js", "./manifest.webmanifest",
];

self.addEventListener("install", (e) => {
  // Un archivo que falte (p. ej. config.js todavía sin crear) no debe tumbar
  // la instalación completa: se cachea lo que haya.
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(SHELL.map((u) => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      /* Y AVISAR. `clients.claim()` hace que el worker nuevo mande, pero la
         pagina que ya esta abierta sigue siendo la vieja: en un iPhone con la
         app instalada, esa pagina puede vivir dias sin recargarse, y desde el
         telefono no hay forma de forzarla. Con este aviso se recarga sola. */
      .then(() => self.clients.matchAll({ type: "window" }))
      .then((cs) => cs.forEach((c) => c.postMessage({ tipo: "sw-actualizado", cache: CACHE })))
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);

  // Todo lo que va a Supabase pasa directo, sin tocar la caché.
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;

  /* Los planos del mapa: de la caché si están, y punto.
     Son 19 MB que no cambian nunca, y pidiéndolos siempre a la red se comían el
     ancho de banda que necesitaba el código. Con la señal del valle eso acababa
     en lo peor posible: el `luces.js` recién desplegado no llegaba a tiempo, se
     servía el viejo de la caché, y el panel se quedaba con una versión mezclada
     sin decir nada. Cuando una imagen cambie de verdad, se sube la versión de
     la caché y entran todas de nuevo. */
  if (url.pathname.includes("/luces/")) {
    e.respondWith((async () => {
      const guardada = await caches.match(e.request);
      if (guardada) return guardada;
      const red = await fetch(e.request);
      if (red && red.ok) (await caches.open(CACHE)).put(e.request, red.clone());
      return red;
    })());
    return;
  }

  e.respondWith((async () => {
    const pedido = fetch(e.request, { cache: "no-cache" });
    try {
      /* 8 segundos y no 3. El tope existe para que el panel abra con mala señal,
         no para servir código viejo a la primera de cambio: estos archivos pesan
         kilobytes y lo que se juega es que la app sea la de ahora o la de hace
         tres despliegues. Esperar cinco segundos más una vez sale más barato que
         mirar una pantalla que no coincide con lo que se acaba de arreglar. */
      const red = await Promise.race([
        pedido,
        new Promise((_, rechazar) => setTimeout(() => rechazar(new Error("lento")), 8000)),
      ]);
      if (red && red.ok) {
        const c = await caches.open(CACHE);
        c.put(e.request, red.clone());
      }
      return red;
    } catch {
      const guardado = await caches.match(e.request);
      if (guardado) return guardado;
      if (e.request.mode === "navigate") return (await caches.match("./index.html")) || pedido;
      /* Un script nunca se reemplaza por la pagina: eso dejaba la app en blanco.
         Recien actualizada la cache no tiene `?v=`: se busca sin eso, y si no, se
         espera a la red lo que haga falta. */
      return (await (await caches.open(CACHE)).match(e.request, { ignoreSearch: true })) || pedido;
    }
  })());
});

/* ═══════════════════════════════════════════════════════════════════════════
   Avisos al teléfono
   ═══════════════════════════════════════════════════════════════════════════
   Llegan cifrados desde la Edge Function `avisos`. El service worker es lo
   único que sigue vivo con la app cerrada, así que es aquí donde se muestran. */

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { titulo: "Valle Aventura", cuerpo: "" }; }

  const urgente = d.urgencia === "alta";

  e.waitUntil(self.registration.showNotification(d.titulo || "Valle Aventura", {
    body: d.cuerpo || "",
    icon: "./icono-192.png",
    badge: "./icono-192.png",
    /* Agrupar por destino: tres pedidos seguidos de la misma cabaña actualizan
       un aviso en vez de apilar tres. Los urgentes NO se agrupan — cada avería
       merece su propia línea.
       Las TAREAS tampoco. Agruparlas por destino haría que el recordatorio de
       las 9:30 borrara de la pantalla el de las 9:00 sin haberlo leído, y son
       dos cosas distintas que hay que hacer, no dos versiones de la misma. */
    /* Un urgente NO se agrupa con nada, pero tampoco puede ir SIN tag: la
       especificacion obliga a que `renotify` lleve un tag no vacio, y Chrome
       lanza un TypeError que deja el aviso sin mostrar. Safari en iPhone
       ignora `renotify`, asi que el fallo solo aparecia en Android — y
       justamente en las averias, que es lo que hay que ver. Un tag propio por
       aviso da las dos cosas: linea propia y renotify valido. */
    tag: urgente ? "urgente-" + (d.id || Date.now())
       : d.destino === "tareas" ? "tarea-" + d.id
       : (d.destino || "valle"),
    renotify: urgente,
    /* `requireInteraction` mantiene el aviso en pantalla hasta que se toca.
       Solo para lo urgente: si se aplicara a todo, la pantalla de bloqueo
       acabaría llena y dejaría de mirarse. */
    requireInteraction: urgente,
    vibrate: urgente ? [200, 80, 200] : [100],
    data: { destino: d.destino || "calendario", id: d.id },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const destino = (e.notification.data && e.notification.data.destino) || "calendario";
  e.waitUntil((async () => {
    const abiertas = await clients.matchAll({ type: "window", includeUncontrolled: true });
    /* Si el panel ya está abierto se reutiliza esa ventana y se le dice a qué
       pestaña ir. Abrir una segunda copia deja al usuario con dos paneles
       desincronizados.

       LA APP DE ATLAS NO CUENTA como panel abierto, aunque viva en el mismo
       origen: `includeUncontrolled` devuelve TODAS las ventanas del dominio,
       /atlas/ incluida. Sin este filtro, con la app de Atlas abierta y el panel
       no, tocar un aviso del panel enfocaba la ventana de Atlas y le mandaba un
       "ve a huespedes" que esa app no escucha — o sea, el aviso no llevaba a
       ninguna parte. */
    const raiz = self.registration.scope;
    for (const c of abiertas) {
      if (c.url.startsWith(raiz) && !c.url.startsWith(raiz + "atlas/")) {
        await c.focus();
        c.postMessage({ tipo: "ir", destino });
        return;
      }
    }
    await clients.openWindow("./index.html#" + destino);
  })());
});
