import fs from "node:fs";
import path from "node:path";
import * as cheerio from "cheerio";
import { chromium } from "playwright";

const ORIGENES = [
  { id: "loteriadehoy", url: "https://loteriadehoy.com" },
  { id: "elcalamar", url: "https://elcalamardelasuerte.com" },
  { id: "rodacadiz", url: "https://rodacadiz.com" }
];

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

const PALABRAS_SORTEO = /(lotto|loto|granjita|guacharo|guacharito|selva|centena|chance|ruleta|granja|ricachona|jungla|chaima|triple|trio|zulia|tachira|caracas|caliente|zamorano|dorado|facil|monje|activo|condor|tropigana|fruitagana|zoologico|pantera|cardenal|fauna|foca|calamar|ruco|ruca)/i;
const RUIDO = /^(pendiente|esperando|activa|sorteos oficiales|estadisticas|compartir|hora|triple|terminal|signo|letra|comodin|por salir|hoy)$/i;

const sinAcentos = (txt) =>
  String(txt || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const aSlug = (txt) =>
  sinAcentos(txt).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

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
  if (h > 23) return null;
  return { hora: h, texto: `${String(h).padStart(2, "0")}:${m[2]}` };
}

async function bajarImagenLocal(ruletaSlug, codigo, urlImg) {
  if (!urlImg || !codigo) return "";
  const ext = (urlImg.split("?")[0].match(/\.(webp|png|jpg|jpeg)$/i)?.[0] || ".webp").toLowerCase();
  const carpeta = path.join("img", ruletaSlug);
  const destino = path.join(carpeta, `${codigo}${ext}`);
  if (fs.existsSync(destino)) return destino.replace(/\\/g, "/");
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

async function leerPagina(context, origen) {
  const page = await context.newPage();
  try {
    await page.goto(origen.url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(3500);
    const html = await page.content();
    const $ = cheerio.load(html);
    $("script, style, noscript, svg").remove();

    const imgsPorCodigo = new Map();
    $("img").each((_, el) => {
      const src = $(el).attr("data-src") || $(el).attr("src") || "";
      if (!src || /logo|ads|banner|favicon|cookie/i.test(src)) return;
      const urlAbs = new URL(src, origen.url).href;
      const pista = `${$(el).attr("alt") || ""} ${src}`;
      const m = pista.match(/(?:^|[^0-9])(00|[0-9]{1,2})(?:[^0-9]|$)/);
      if (m && !imgsPorCodigo.has(m[1])) {
        imgsPorCodigo.set(m[1], urlAbs);
      }
    });

    $("br, p, div, li, tr, td, th, span, h1, h2, h3, h4, strong, b").after("\n");
    const tokens = $("body").text()
      .split(/\r?\n/)
      .map((t) => t.replace(/\s+/g, " ").trim())
      .filter((t) => t.length > 0 && t.length <= 80 && !RUIDO.test(sinAcentos(t)));

    const hallazgos = [];
    let grupoActual = "";

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const h = extraerHora24(tok);

      if (!h && PALABRAS_SORTEO.test(sinAcentos(tok)) && tok.length <= 42 && !/^\d/.test(tok)) {
        grupoActual = tok;
        continue;
      }

      if (!h) continue;

      const previo = tokens[i - 1] || "";
      const ruletaTexto =
        PALABRAS_SORTEO.test(sinAcentos(previo)) && !extraerHora24(previo) && previo.length <= 42
          ? previo
          : grupoActual;
      if (!ruletaTexto) continue;

      const sig1 = tokens[i + 1] || "";
      const sig2 = tokens[i + 2] || "";
      const combinado = `${tok} ${sig1} ${sig2}`.replace(/\s+/g, " ").trim();
      if (/pendiente|esperando|por salir/i.test(combinado)) continue;

      const mGuion = combinado.match(/\b(00|\d{1,2})\s*[-–]\s*([A-Za-zÁÉÍÓÚáéíóúÑñ ]{3,22})/);
      const mNombreNum = combinado.match(/\b([A-Za-zÁÉÍÓÚáéíóúÑñ]{3,18})\s+(00|\d{1,2})\b/);
      const mTriple = `${sig1} ${sig2}`.match(/\b(\d{3})\b/);

      const ruletaSlug = aSlug(ruletaTexto);
      const esTriple =
        /(triple|trio|terminal|ruco|ruca)/i.test(sinAcentos(ruletaTexto)) ||
        (ruletaSlug === "la_ricachona" && Boolean(mTriple) && !mGuion);

      if (mGuion && !esTriple) {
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
      } else if (mNombreNum && !esTriple && !/^(am|pm)$/i.test(mNombreNum[1])) {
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
      } else if (esTriple && mTriple) {
        hallazgos.push({
          tipo: "triples",
          ruleta: ruletaSlug,
          titulo: mTriple[1],
          horaNum: h.hora,
          horaTxt: h.texto,
          codigo: mTriple[1],
          imagenRemota: ""
        });
      }
    }

    console.log(`${origen.id} -> html: ${html.length} bytes, tokens: ${tokens.length}, items: ${hallazgos.length}`);
    return hallazgos;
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

  if (estado.horasCerradas.includes(reloj.hora)) {
    console.log(`Hora ${reloj.hora}:00 ya completa; se omiten consultas.`);
    return;
  }

  const previo = leerJson(rutaDatos, { fecha: reloj.fecha, registros: {} });
  const registros = previo.fecha === reloj.fecha ? previo.registros : {};

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      userAgent: HEADERS["User-Agent"],
      locale: "es-VE",
      timezoneId: "America/Caracas"
    });

    for (const origen of ORIGENES) {
      try {
        const lista = await leerPagina(context, origen);
        for (const item of lista) {
          const clave = `${item.tipo}__${item.ruleta}__${item.horaTxt}`;
          if (registros[clave]) continue;
          const imgLocal = item.imagenRemota
            ? await bajarImagenLocal(item.ruleta, item.codigo, item.imagenRemota)
            : "";
          registros[clave] = {
            tipo: item.tipo,
            ruleta: item.ruleta,
            titulo: item.titulo,
            horaNum: item.horaNum,
            horaTxt: item.horaTxt,
            valor: item.codigo,
            imagen: imgLocal,
            imagenRespaldo: item.imagenRemota,
            fuente: origen.id
          };
        }
      } catch (e) {
        console.log(`Fallo ${origen.id}: ${e.message}`);
      }
    }
  } finally {
    await browser.close();
  }

  const enEstaHora = Object.values(registros).filter((r) => r.horaNum === reloj.hora).length;
  const meta = METAS_POR_HORA[reloj.hora] ?? 12;
  if (enEstaHora >= meta && !estado.horasCerradas.includes(reloj.hora)) {
    estado.horasCerradas.push(reloj.hora);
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
