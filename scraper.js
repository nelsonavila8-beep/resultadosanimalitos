import fs from "node:fs";
import path from "node:path";
import * as cheerio from "cheerio";
import { chromium } from "playwright";

function crearOrigenes() {
  const ldh = "https://" + "loteriadehoy.com";
  const roda = "https://" + "rodacadiz.com" + "/resultados/";
  return [
    { id: "loteriadehoy_anim", url: ldh + "/animalitos/resultados/" },
    { id: "rodacadiz_triples", url: roda + "?tipo=triples" }
  ];
}

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "es-VE,es;q=0.9,en;q=0.8"
};

const METAS_POR_HORA = {
  8: 12, 9: 16, 10: 16, 11: 16, 12: 16,
  13: 16, 14: 16, 15: 16, 16: 16, 17: 16,
  18: 16, 19: 16, 20: 6
};

const PALABRAS_SORTEO = /(lotto|loto|granjita|guacharo|guacharito|selva|centena|chance|ruleta|ruletica|granja|granjazo|ricachona|jungla|chaima|triple|trio|trinapa|zulia|tachira|caracas|caliente|zamorano|dorado|facil|monje|activo|condor|cazaloton|mega animal|super gana|zoologico|ruca|terminal)/i;
const RUIDO = /^(pendiente|esperando|activa|sorteos oficiales|estadisticas|compartir|hora|triple|terminal|signo|letra|comodin|por salir|hoy|sorteo|consultar|inicio)$/i;

const sinAcentos = (txt) =>
  String(txt || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const aSlug = (txt) =>
  sinAcentos(txt).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const ALIAS_RULETA = {
  lotto_activo_int_lotto_internacional: "lotto_activo_internacional",
  lotto_activo_rd_int: "lotto_activo_internacional",
  lotto_activo_2_monje_millonario: "monje_millonario",
  granja_millonaria: "granja_millionaria",
  triple_chance: "chance",
  triple_zulia: "loteria_del_zulia",
  triple_caracas: "loteria_de_caracas",
  triple_centena: "centena"
};
const normalizarRuleta = (slug) => ALIAS_RULETA[slug] || slug;

const ORDEN_ANIMALITOS = [
  "lotto_activo",
  "la_granjita",
  "guacharo_activo",
  "monje_millonario",
  "selva_plus",
  "el_guacharito_millonario",
  "lotto_activo_internacional",
  "loto_chaima",
  "centena_animalitos",
  "centena_plus",
  "granja_millionaria",
  "chance_con_animalitos",
  "la_ricachona",
  "ruleta_activa",
  "mega_animal_40"
];

const ORDEN_TRIPLES = [
  "trio_activo",
  "la_ricachona",
  "triple_facil",
  "centena",
  "chance",
  "triple_zamorano",
  "loteria_del_zulia",
  "loteria_de_caracas",
  "triple_caliente",
  "triple_tachira"
];

const PERMITIDAS_ANIMALITOS = new Set(ORDEN_ANIMALITOS);
const PERMITIDAS_TRIPLES = new Set(ORDEN_TRIPLES);

function relojCaracas() {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Caracas",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false
  }).formatToParts(new Date());
  const get = (k) => partes.find((p) => p.type === k)?.value || "00";
  const h = Number(get("hour")) % 24;
  return {
    fecha: `${get("year")}-${get("month")}-${get("day")}`,
    hora: h,
    etiqueta: `${String(h).padStart(2, "0")}:${get("minute")}`
  };
}

function leerJson(ruta, defecto) {
  try {
    return JSON.parse(fs.readFileSync(ruta, "utf8"));
  } catch {
    return defecto;
  }
}

function extraerHora24(texto) {
  const m = String(texto).match(/\b(\d{1,2}):(\d{2})\s*(AM|PM)?\b/i);
  if (!m) return null;
  let h = Number(m[1]);
  const mer = (m[3] || "").toUpperCase();
  if (mer === "PM" && h < 12) h += 12;
  if (mer === "AM" && h === 12) h = 0;
  if (!mer && h >= 1 && h <= 7) h += 12;
  if (h < 8 || h > 23) return null;
  return { hora: h, texto: `${String(h).padStart(2, "0")}:${m[2]}` };
}

function decodificarAlt(altRaw) {
  const alt = String(altRaw || "").trim();
  if (!alt) return "";
  if (/^[A-Za-z0-9+/]{4,}={0,2}$/.test(alt) && alt.length % 4 === 0) {
    try {
      const dec = Buffer.from(alt, "base64").toString("utf8").trim();
      if (/^[A-Za-zÁÉÍÓÚáéíóúÑñ0-9 \-]{3,28}$/.test(dec)) return dec;
    } catch {
      return alt;
    }
  }
  return alt;
}

function extraerUrlRealImagen(src, baseUrl) {
  if (!src) return "";
  try {
    const u = new URL(src, baseUrl);
    const embebida = u.searchParams.get("url");
    if (embebida && /^[A-Za-z0-9+/=_-]+$/.test(embebida)) {
      const dec = Buffer.from(embebida, "base64").toString("utf8");
      if (/^https?:\/\//i.test(dec)) return dec;
    }
    return u.href;
  } catch {
    return src;
  }
}

async function bajarImagenLocal(ruletaSlug, codigo, urlImg) {
    if (!codigo) return "";
  const carpeta = path.join("img", ruletaSlug);
  if (fs.existsSync(carpeta)) {
    const previa = fs.readdirSync(carpeta).find((f) => f.startsWith(`${codigo}.`));
    if (previa) return path.join(carpeta, previa).replace(/\\/g, "/");
  }
  if (!urlImg) return "";
  const ext = (urlImg.split("?")[0].match(/\.(webp|png|jpg|jpeg)$/i)?.[0] || ".png").toLowerCase();
  const destino = path.join(carpeta, `${codigo}${ext}`);
  try {
    const resp = await fetch(urlImg, { headers: HEADERS });
    if (!resp.ok) return urlImg;
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.mkdirSync(carpeta, { recursive: true });
    fs.writeFileSync(destino, buf);
    return destino.replace(/\\/g, "/");
  } catch {
    return urlImg;
  }
}

function extraer1000Resultados($, origenUrl) {
  const items = [];
  const tituloPagina = $("h1").first().text().trim() || "Zoologico Activo";
  const ruletaDefecto = aSlug(tituloPagina);

  $("img").each((_, el) => {
    const srcRaw = $(el).attr("data-src") || $(el).attr("src") || "";
    const urlReal = extraerUrlRealImagen(srcRaw, origenUrl);
    if (!urlReal || /logo|ads|banner|favicon/i.test(urlReal)) return;

    const mRuta = urlReal.match(/\/animals\/([^/]+)\/(00|\d{1,2})\.(png|webp|jpg|jpeg)/i);
    if (!mRuta) return;

    const ruleta = aSlug(mRuta[1]) || ruletaDefecto;
    const codigo = mRuta[2];
    const animal = decodificarAlt($(el).attr("alt"));
    const bloque = $(el).closest("div, article, section, li").parent().text().replace(/\s+/g, " ");
    const h = extraerHora24(bloque);
    if (!h) return;

    items.push({
      tipo: "animalitos",
      ruleta,
      titulo: animal ? `${codigo} ${animal}` : codigo,
      horaNum: h.hora,
      horaTxt: h.texto,
      codigo,
      imagenRemota: urlReal
    });
  });

  return items;
}

const SIGNOS_3 = /^(ARI|TAU|GEM|CAN|LEO|VIR|LIB|ESC|SAG|CAP|ACU|PIS)$/i;
const ES_TERMINAL = /(terminal|la_ruca|el_terminalito)/i;

function extraerLdhAnimalitos($, origenUrl) {
  const items = [];
  let ruletaActual = "";
  let ultimaImg = "";
  let ultimoAnimal = null;

  $("h2, h3, img, h4, h5").each((_, el) => {
    const tag = el.tagName?.toLowerCase();

    if (tag === "h2" || tag === "h3") {
      const bruto = $(el).text().replace(/\s+/g, " ").trim();
      const txt = bruto.replace(/^resultados\s+(de\s+)?/i, "").trim();
      if (/publicidad|contacto|quien somos|enlaces/i.test(txt)) {
        ruletaActual = "";
        return;
      }
      if (PALABRAS_SORTEO.test(sinAcentos(txt)) && txt.length <= 54) {
        ruletaActual = aSlug(txt);
        ultimaImg = "";
        ultimoAnimal = null;
      }
      return;
    }

    if (!ruletaActual) return;

    if (tag === "img") {
      const src = $(el).attr("data-src") || $(el).attr("src") || "";
      if (src && !/patronus|ads|logo|side-|banner|icon|favicon/i.test(src)) {
        ultimaImg = extraerUrlRealImagen(src, origenUrl);
      }
      return;
    }

    if (tag === "h4") {
      const txt = $(el).text().replace(/\s+/g, " ").trim();
      const m = txt.match(/^(00|\d{1,2})\s+([A-Za-zÁÉÍÓÚáéíóúÑñ ]{3,24})$/);
      if (m) {
        ultimoAnimal = { codigo: m[1], nombre: m[2].trim() };
      }
      return;
    }

    if (tag === "h5" && ultimoAnimal) {
      const h = extraerHora24($(el).text());
      if (h) {
        items.push({
          tipo: "animalitos",
          ruleta: ruletaActual,
          titulo: `${ultimoAnimal.codigo} ${ultimoAnimal.nombre}`,
          horaNum: h.hora,
          horaTxt: h.texto,
          codigo: ultimoAnimal.codigo,
          imagenRemota: ultimaImg
        });
      }
      ultimoAnimal = null;
      ultimaImg = "";
    }
  });

  return items;
}

function extraerLdhLoterias($) {
  const items = [];
  $("br, p, div, li, tr, td, th, span, h1, h2, h3, h4, h5, strong, b").after("\n");
  const lineas = $("body").text()
    .split(/\r?\n/)
    .map((t) => t.replace(/\s+/g, " ").trim())
    .filter((t) => t.length > 0 && t.length <= 60);

  let loteria = "";
  let horaActual = null;
  let triples = [];
  let signo = "";

  const cerrarSorteo = () => {
    if (loteria && horaActual && triples.length > 0 && !ES_TERMINAL.test(loteria)) {
      const cols = triples.slice(0, 4);
      items.push({
        tipo: "triples",
        ruleta: loteria,
        titulo: signo ? `${cols.join(" | ")} · ${signo}` : cols.join(" | "),
        horaNum: horaActual.hora,
        horaTxt: horaActual.texto,
        codigo: cols[0],
        imagenRemota: ""
      });
    }
    horaActual = null;
    triples = [];
    signo = "";
  };

  for (const linea of lineas) {
    
    if (/quieres hacer publicidad|contacto/i.test(linea)) {
      cerrarSorteo();
      break;
    }

    const h = extraerHora24(linea);
    if (h) {
      cerrarSorteo();
      horaActual = h;
      const resto = linea.replace(/\b\d{1,2}:\d{2}\s*(AM|PM)?\b/gi, " ").trim();
      const numsInline = resto.match(/\b\d{3}\b/g);
      if (numsInline) triples.push(...numsInline);
      const sigInline = resto.match(/\b(ARI|TAU|GEM|CAN|LEO|VIR|LIB|ESC|SAG|CAP|ACU|PIS)\b/i);
      if (sigInline) {
        signo = sigInline[1].charAt(0).toUpperCase() + sigInline[1].slice(1).toLowerCase();
      }
      continue;
    }

    if (PALABRAS_SORTEO.test(sinAcentos(linea)) && !/^\d/.test(linea) && linea.length <= 38) {
      cerrarSorteo();
      loteria = aSlug(linea);
      continue;
    }

    if (!loteria || !horaActual) continue;

    if (/^\d{3}$/.test(linea)) {
      triples.push(linea);
    } else if (SIGNOS_3.test(linea)) {
      signo = linea.charAt(0).toUpperCase() + linea.slice(1).toLowerCase();
    }
  }

  cerrarSorteo();
  return items;
}

async function leerPagina(context, origen) {
  const page = await context.newPage();
  try {
    await page.goto(origen.url, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(3500);
    const html = await page.content();
    const $ = cheerio.load(html);
    $("script, style, noscript, svg").remove();
    if (origen.id === "loteriadehoy_anim") {
      const anims = extraerLdhAnimalitos($, origen.url);
      console.log(`${origen.id} -> animalitos: ${anims.length}, triples: 0`);
      return anims;
    }

    if (origen.id === "loteriadehoy_loterias") {
      const trips = extraerLdhLoterias($);
      console.log(`${origen.id} -> animalitos: 0, triples: ${trips.length}`);
      return trips;
    }


    const hallazgos = [];
    if (origen.id === "milresultados") {
      hallazgos.push(...extraer1000Resultados($, origen.url));
    }
        if (origen.id === "loteriadehoy_animalitos") {
      $("img").each((_, el) => {
        const src = $(el).attr("data-src") || $(el).attr("src") || "";
        if (!src || /logo|ads|banner|favicon|cookie|icon/i.test(src)) return;
        const urlAbs = extraerUrlRealImagen(src, origen.url);

        let nodo = $(el).parent();
        let textoCard = "";
        for (let nivel = 0; nivel < 4 && nodo.length; nivel++) {
          const t = nodo.text().replace(/\s+/g, " ").trim();
          if (extraerHora24(t) && t.length <= 160) {
            textoCard = t;
            break;
          }
          nodo = nodo.parent();
        }
        if (!textoCard) return;

        const h = extraerHora24(textoCard);
        const mRuleta = textoCard.match(PALABRAS_SORTEO);
        if (!h || !mRuleta) return;

        const sinHora = textoCard.replace(/\b\d{1,2}:\d{2}\s*(AM|PM)?\b/gi, " ").trim();
        const mAnim =
          sinHora.match(/\b(00|\d{1,2})\s*[-–.]?\s*([A-Za-zÁÉÍÓÚáéíóúÑñ]{3,20})\b/) ||
          sinHora.match(/\b([A-Za-zÁÉÍÓÚáéíóúÑñ]{3,20})\s*[-–.]?\s*(00|\d{1,2})\b/);
        if (!mAnim) return;

        const esNumPrimero = /^\d+$/.test(mAnim[1]);
        const codigo = esNumPrimero ? mAnim[1] : mAnim[2];
        const animal = (esNumPrimero ? mAnim[2] : mAnim[1]).trim();
        const ruleta = aSlug(mRuleta[0]);

        hallazgos.push({
          tipo: "animalitos",
          ruleta,
          titulo: `${codigo} ${animal}`,
          horaNum: h.hora,
          horaTxt: h.texto,
          codigo,
          imagenRemota: urlAbs
        });
      });
    }


    const imgsPorCodigo = new Map();
    $("img").each((_, el) => {
      const src = $(el).attr("data-src") || $(el).attr("src") || "";
      if (!src || /logo|ads|banner|favicon|cookie/i.test(src)) return;
      const urlAbs = extraerUrlRealImagen(src, origen.url);
      const pista = `${decodificarAlt($(el).attr("alt"))} ${urlAbs}`;
      const m = pista.match(/(?:^|[^0-9])(00|[0-9]{1,2})(?:[^0-9]|$)/);
      if (m && !imgsPorCodigo.has(m[1])) {
        imgsPorCodigo.set(m[1], urlAbs);
      }
    });

    let tablaGrupo = "";
    $("h1, h2, h3, h4, caption, tr").each((_, el) => {
      const tag = el.tagName?.toLowerCase();
      if (tag !== "tr") {
        const t = $(el).text().replace(/\s+/g, " ").trim();
        if (PALABRAS_SORTEO.test(sinAcentos(t)) && t.length <= 45) tablaGrupo = t;
        return;
      }
      const celdas = $(el).find("th, td").map((__, c) => $(c).text().replace(/\s+/g, " ").trim()).get();
      if (celdas.length < 2) return;
      const filaTxt = celdas.join(" ");
      const h = extraerHora24(filaTxt);
      if (!h || !tablaGrupo) return;

      const triples = celdas.slice(1).join(" ").match(/\b\d{3}\b/g);
      if (triples && triples.length >= 1) {
        const columnas = triples.slice(0, 4);
        const signo = celdas.slice(1).join(" ").match(/\b(ARI|TAU|GEM|CAN|LEO|VIR|LIB|ESC|SAG|CAP|ACU|PIS|Aries|Tauro|Géminis|Geminis|Cáncer|Cancer|Leo|Virgo|Libra|Escorpio|Sagitario|Capricornio|Acuario|Piscis)\b/i);
        const textoFinal = signo ? `${columnas.join(" | ")} · ${signo[1]}` : columnas.join(" | ");
        hallazgos.push({
          tipo: "triples",
          ruleta: aSlug(tablaGrupo),
          titulo: textoFinal,
          horaNum: h.hora,
          horaTxt: h.texto,
          codigo: columnas[0],
          imagenRemota: ""
        });
      }
    });

    $("br, p, div, li, tr, td, th, span, h1, h2, h3, h4, strong, b").after("\n");
    const tokens = $("body").text()
      .split(/\r?\n/)
      .map((t) => t.replace(/\s+/g, " ").trim())
      .filter((t) => t.length > 0 && t.length <= 80 && !RUIDO.test(sinAcentos(t)));

    let grupoActual = "";
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const h = extraerHora24(tok);

      if (!h && PALABRAS_SORTEO.test(sinAcentos(tok)) && tok.length <= 42 && !/^\d/.test(tok)) {
        grupoActual = tok;
        continue;
      }
      if (!h) continue;

      const ant2 = tokens[i - 2] || "";
      const ant1 = tokens[i - 1] || "";
      const ruletaTexto =
        PALABRAS_SORTEO.test(sinAcentos(ant1)) && !extraerHora24(ant1) && ant1.length <= 42
          ? ant1
          : grupoActual;
      if (!ruletaTexto) continue;

      const sig = tokens.slice(i + 1, i + 6).filter((x) => !extraerHora24(x));
      const ventana = `${tok} ${sig.slice(0, 3).join(" ")}`.replace(/\s+/g, " ").trim();
      if (/pendiente|esperando|espera|por salir/i.test(ventana)) continue;

      const ruletaSlug = aSlug(ruletaTexto);
      const esTriple =
        /(triple|trio|trinapa|terminal|ruca)/i.test(sinAcentos(ruletaTexto)) ||
        (ruletaSlug === "la_ricachona" && !/animal/i.test(sinAcentos(ruletaTexto)));

        if (esTriple) {
        const encontrados = [];
        for (let j = i + 1; j < Math.min(tokens.length, i + 6); j++) {
          const celda = tokens[j];
          if (extraerHora24(celda) || PALABRAS_SORTEO.test(sinAcentos(celda))) break;
          const nums = celda.match(/\b\d{3}\b/g);
          if (nums) encontrados.push(...nums);
          if (encontrados.length >= 4) break;
        }
        if (encontrados.length > 0) {
          const cols = encontrados.slice(0, 4);
          hallazgos.push({
            tipo: "triples",
            ruleta: ruletaSlug,
            titulo: cols.join(" | "),
            horaNum: h.hora,
            horaTxt: h.texto,
            codigo: cols[0],
            imagenRemota: ""
          });
        }
        continue;
      }

      const ES_SIGNO = /^(am|pm|del|las|los|por|sorteo|espera|esperando|pendiente|activo|activa|internacional|millonario|plus|animalitos|animal|chaima|chance|ruleta|lotto|loto|granjita|selva|centena|monje|guacharo|guacharito|aries|tauro|geminis|cancer|leo|virgo|libra|escorpio|sagitario|capricornio|acuario|piscis)$/i;
      const palabrasRuleta = new Set(aSlug(ruletaTexto).split("_"));
      const mGuion = ventana.match(/\b(00|\d{1,2})\s*[-–]?\s*([A-Za-zÁÉÍÓÚáéíóúÑñ]{3,20})\b/);
      const mNombreNum = ventana.match(/\b([A-Za-zÁÉÍÓÚáéíóúÑñ]{3,18})\s+(00|\d{1,2})\b/);

      if (mGuion && !ES_SIGNO.test(sinAcentos(mGuion[2])) && !palabrasRuleta.has(aSlug(mGuion[2]))) {
        const codigo = mGuion[1];
        const animal = mGuion[2].trim();
        hallazgos.push({
          tipo: "animalitos",
          ruleta: ruletaSlug,
          titulo: `${codigo} ${animal}`,
          horaNum: h.hora,
          horaTxt: h.texto,
          codigo,
          imagenRemota: imgsPorCodigo.get(codigo) || ""
        });
      } else if (mNombreNum && !ES_SIGNO.test(sinAcentos(mNombreNum[1])) && !palabrasRuleta.has(aSlug(mNombreNum[1]))) {
        const animal = mNombreNum[1].trim();
        const codigo = mNombreNum[2];
        hallazgos.push({
          tipo: "animalitos",
          ruleta: ruletaSlug,
          titulo: `${codigo} ${animal}`,
          horaNum: h.hora,
          horaTxt: h.texto,
          codigo,
          imagenRemota: imgsPorCodigo.get(codigo) || ""
        });
      }
    }

    const filtrados =
      origen.id === "rodacadiz_triples"
        ? hallazgos.filter((x) => x.tipo === "triples")
        : hallazgos;
    const nAnim = filtrados.filter((x) => x.tipo === "animalitos").length;
    const nTrip = filtrados.filter((x) => x.tipo === "triples").length;
    console.log(`${origen.id} -> animalitos: ${nAnim}, triples: ${nTrip}`);
    return filtrados;
  } finally {
    await page.close();
  }
}

async function ejecutar() {
    const reloj = relojCaracas();
  const rutaEstado = path.join("data", "estado.json");
  const rutaDatos = path.join("data", "resultados.json");
  const estado = leerJson(rutaEstado, { fecha: reloj.fecha, horasCerradas: [] });
  if (estado.fecha !== reloj.fecha) {
    estado.fecha = reloj.fecha;
    estado.horasCerradas = [];
  }
  
  const previo = leerJson(rutaDatos, { fecha: reloj.fecha, registros: {} });
  const registros = previo.fecha === reloj.fecha ? previo.registros : {};
  const BASURA_GUARDADA = /\b(espera|esperando|pendiente|internacional|activo|millonario|plus|animalitos|animal|chaima)\b/i;
   for (const [k, v] of Object.entries(registros)) {
    if (v.fuente === "rodacadiz_anim" || v.fuente === "milresultados") {
      delete registros[k];
      continue;
    }
    if (
      k.includes("lotto_activo_int_lotto_internacional") ||
      k.includes("lotto_activo_2_monje_millonario")
    ) {
      delete registros[k];
      continue;
    }
    const [hV, mV] = String(v.horaTxt || "99:99").split(":").map(Number);
    const minAhora = reloj.hora * 60 + Number(reloj.etiqueta.split(":")[1] || 0);
    if (BASURA_GUARDADA.test(v.titulo || "") || hV * 60 + (mV || 0) > minAhora + 2) {
      delete registros[k];
    }
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      userAgent: HEADERS["User-Agent"],
      locale: "es-VE",
      timezoneId: "America/Caracas"
    });

    const ldh = "https://" + "loteriadehoy.com";
    const lotoven = "https://" + "lotoven.com";
    const roda = "https://" + "rodacadiz.com" + "/resultados/";

    const consultarConRespaldo = async (principal, respaldo) => {
      try {
        const lista = await leerPagina(context, principal);
        if (lista.length > 0) return lista;
        console.log(`${principal.id} devolvió 0; usando respaldo ${respaldo.url}`);
      } catch (e) {
        console.log(`Fallo ${principal.id}: ${e.message}; usando respaldo ${respaldo.url}`);
      }
      try {
        return await leerPagina(context, respaldo);
      } catch (e2) {
        console.log(`Fallo respaldo ${respaldo.url}: ${e2.message}`);
        return [];
      }
    };

    const anims = await consultarConRespaldo(
      { id: "loteriadehoy_anim", url: ldh + "/animalitos/resultados/" },
      { id: "loteriadehoy_anim", url: lotoven + "/animalitos/" }
    );
    const trips = await consultarConRespaldo(
      { id: "rodacadiz_triples", url: roda + "?tipo=triples" },
      { id: "loteriadehoy_loterias", url: ldh + "/loterias/resultados/" }
    );

    for (const item of [...anims, ...trips]) {
      const minutosAhora = reloj.hora * 60 + Number(reloj.etiqueta.split(":")[1] || 0);
      const [hItem, mItem] = item.horaTxt.split(":").map(Number);
      const minutosItem = hItem * 60 + (mItem || 0);
      if (minutosItem > minutosAhora + 5) continue;
      if (/\bultimo\b/i.test(sinAcentos(item.titulo || ""))) continue;

      item.ruleta = normalizarRuleta(item.ruleta);
      const permitidas =
        item.tipo === "animalitos" ? PERMITIDAS_ANIMALITOS : PERMITIDAS_TRIPLES;
      if (!permitidas.has(item.ruleta)) continue;

      const clave = `${item.tipo}__${item.ruleta}__${item.horaTxt}`;
      const existente = registros[clave];
      const mejoraTriple =
        item.tipo === "triples" &&
        existente &&
        item.titulo.length > existente.titulo.length;

      if (existente && !mejoraTriple) continue;

      const imgLocal = item.imagenRemota
        ? await bajarImagenLocal(item.ruleta, item.codigo, item.imagenRemota)
        : existente?.imagen || "";

      registros[clave] = {
        tipo: item.tipo,
        ruleta: item.ruleta,
        titulo: item.titulo,
        horaNum: item.horaNum,
        horaTxt: item.horaTxt,
        valor: item.codigo,
        imagen: imgLocal,
        imagenRespaldo: item.imagenRemota || existente?.imagenRespaldo || "",
        fuente: item.tipo === "animalitos" ? "loteriadehoy_anim" : "rodacadiz_triples"
      };
    }

  } finally {
    await browser.close();
  }

  fs.mkdirSync("data", { recursive: true });
  fs.writeFileSync(rutaEstado, JSON.stringify(estado, null, 2));
  fs.writeFileSync(
    rutaDatos,
    JSON.stringify({ fecha: reloj.fecha, actualizado: reloj.etiqueta, registros }, null, 2)
  );
  console.log(`Total guardado hoy (${reloj.fecha}): ${Object.keys(registros).length}`);
}

ejecutar();
