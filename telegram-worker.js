const ORIGINE_FIRSTSCANNER = "https://firstscanner.elmnazdn.workers.dev";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(contenu, status = 200) {
  return Response.json(contenu, { status, headers: CORS });
}

function fichiersPhotos(photos) {
  if (!Array.isArray(photos) || photos.length > 50) throw new Error("Limite de 50 photos par envoi.");
  return photos.map(({ code, photo }) => {
    const image = typeof photo === "string" && photo.length <= 400_000
      && photo.match(/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!image) throw new Error("Une photo est invalide.");
    const octets = Uint8Array.from(atob(image[2]), (caractere) => caractere.charCodeAt(0));
    const jpeg = image[1] === "jpeg";
    if (jpeg ? octets[0] !== 255 || octets[1] !== 216
      : octets[0] !== 137 || octets[1] !== 80 || octets[2] !== 78 || octets[3] !== 71) {
      throw new Error("Le format d’une photo est invalide.");
    }
    return {
      fichier: new Blob([octets], { type: "image/" + image[1] }),
      nom: jpeg ? "produit.jpg" : "produit.png",
      legende: code ? "FirstScanner · " + String(code).slice(0, 255) : "FirstScanner · Photo sans code produit",
    };
  });
}

async function telegram(env, methode, corps) {
  const form = corps instanceof FormData;
  const reponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${methode}`, {
    method: "POST",
    headers: form ? undefined : { "Content-Type": "application/json" },
    body: form ? corps : JSON.stringify(corps),
  });
  const resultat = await reponse.json();
  return reponse.ok && resultat.ok === true;
}

async function envoyerLot(env, lot) {
  const formulaire = new FormData();
  formulaire.set("chat_id", env.TELEGRAM_CHAT_ID);
  if (lot.length === 1) {
    const [photo] = lot;
    formulaire.set("photo", photo.fichier, photo.nom);
    formulaire.set("caption", photo.legende);
    return telegram(env, "sendPhoto", formulaire);
  }
  formulaire.set("media", JSON.stringify(lot.map((photo, i) => {
    const cle = `photo${i}`;
    formulaire.set(cle, photo.fichier, photo.nom);
    return { type: "photo", media: "attach://" + cle, caption: photo.legende };
  })));
  return telegram(env, "sendMediaGroup", formulaire);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "POST") return json({ ok: false, error: "Méthode non autorisée" }, 405);
    if (Number(request.headers.get("Content-Length")) > 21_000_000) {
      return json({ ok: false, error: "Envoi trop volumineux." }, 413);
    }
    let texte, photos;
    try {
      const body = await request.json();
      texte = typeof body.text === "string" ? body.text.trim() : "";
      if (!texte || texte.length > 4096) throw new Error("Le message Telegram doit contenir de 1 à 4096 caractères.");
      if (body.photos !== undefined && request.headers.get("Origin") !== ORIGINE_FIRSTSCANNER) {
        return json({ ok: false, error: "Ouvre FirstScanner pour envoyer des photos." }, 403);
      }
      photos = fichiersPhotos(body.photos ?? []);
    } catch (erreur) {
      return json({ ok: false, error: erreur.message || "Envoi invalide." }, 400);
    }
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
      return json({ ok: false, error: "Le bot Telegram n’est pas configuré." }, 503);
    }
    try {
      if (!await telegram(env, "sendMessage", { chat_id: env.TELEGRAM_CHAT_ID, text: texte })) {
        return json({ ok: false, error: "Telegram a refusé le message." }, 502);
      }
    } catch {
      return json({ ok: false, error: "Impossible de joindre Telegram." }, 502);
    }
    let photosEnvoyees = 0;
    for (let debut = 0; debut < photos.length; debut += 10) {
      const lot = photos.slice(debut, debut + 10);
      try {
        if (await envoyerLot(env, lot)) photosEnvoyees += lot.length;
      } catch {
        // Le texte et les photos des lots déjà acceptés restent disponibles.
      }
    }
    return json({ ok: true, photosEnvoyees, photosEchouees: photos.length - photosEnvoyees });
  },
};
