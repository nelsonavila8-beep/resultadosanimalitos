import fs from "node:fs";
import path from "node:path";
import * as cheerio from "cheerio";

const ORIGENES = [
  { id: "principal", url: "https://loteriadehoy.com" },
  { id: "respaldo1", url: "https://elcalamardelasuerte.com" },
  { id: "respaldo2", url: "https://rodacadiz.com" }
];

const METAS_POR_HORA = {
  8: 12, 9: 16, 10: 16, 11: 16, 12: 16,
  13: 16, 14: 16, 15: 16, 16: 16, 17: 16,
  18: 16, 19: 16, 20: 6
};

const aSlug = (txt) =>
  String(txt || "").toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

function relojCaracas() {
  const ahora = new Date();
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Caracas",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false
  }).formatToParts(ahora);
  const get = (k) => partes.find((p) => p.type === k)?.value || "00";
  return {
    fecha: `${get("year")}-${get("month")}-${get("day")}`,
    hora: Number(get("hour")),
    etiqueta: `${get("hour")}:${get("minute")}`
  };
}

function leerJson(ruta, defecto) {
  try {
    return JSON.parse(fs.readFileSync(ruta, "utf8"));
  } catch {
    return defecto;
  }
}

function extraerHora24(textoHora) {
  const m = String(textoHora).match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!m) return null;
  let h = Number(m[1]);
  const mer = (m[3] || "").toUpperCase();
  if (mer === "PM" && h < 12) h += 12;
  if (mer === "AM" && h === 12) h = 0;
  return { hora: h, texto: `${String(h).padStart(2, "0")}:${m[2]}` };
}

async function bajarImagenLocal(ruletaSlug, codigo, urlImg) {
  if (!urlImg || !codigo) return "";
  const ext = (urlImg.split("?")[0].match(/\.(webp|png|jpg|jpeg)$/i)?.[0] || ".webp").toLowerCase();
  const carpeta = path.join("img", ruletaSlug);
  const destino = path.join(carpeta, `${codigo}${ext}`);
  if (fs.existsSync(destino)) return destino.replace(/\\/g, "/");
  try {
    const resp = await fetch(urlImg, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!resp.ok) return urlImg;
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.mkdirSync(carpeta, { recursive: true });
    fs.writeFileSync(destino, buf);
    return destino.replace(/\\/g, "/");
  } catch {
    return urlImg;
  }
}

async function leerPagina(origen) {
    const resp = await fetch(origen.url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "es-VE,es;q=0.9,en;q=0.8"
    }
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const html = await resp.text();
  const $ = cheerio.load(html);
  const hallazgos = [];

  $("img").each((_, img) => {
    const src = $(img).attr("data-src") || $(img).attr("src") || "";
    if (!src || /logo|ads|banner/i.test(src)) return;
    const bloque = $(img).parent().text().replace(/\s+/g, " ").trim();
    const h = extraerHora24(bloque);
    const numMatch = bloque.match(/\b(00|[0-9]{1,2})\b/);
    if (!h || !numMatch) return;
    const urlAbs = new URL(src, origen.url).href;
    const limpio = bloque.replace(/\d{1,2}:\d{2}\s*(AM|PM)?/i, "").trim();
    hallazgos.push({
      tipo: "animalitos",
      ruleta: aSlug(limpio.split(" ").slice(-2).join(" ")) || "ruleta",
      titulo: limpio,
      horaNum: h.hora,
      horaTxt: h.texto,
      codigo: numMatch[1],
      imagenRemota: urlAbs
    });
  });

  $("section, article, div").each((_, box) => {
    const nodos = $(box).children();
    if (nodos.length < 2 || nodos.length > 40) return;
    const texto = $(box).text().replace(/\s+/g, " ").trim();
    const triple = texto.match(/\b(\d{3})\b/);
    const h = extraerHora24(texto);
    if (!triple || !h || texto.length > 260) return;
    const cabecera = $(box).find("h2, h3, strong").first().text().trim();
    if (!cabecera) return;
    hallazgos.push({
      tipo: "triples",
      ruleta: aSlug(cabecera),
      titulo: cabecera,
      horaNum: h.hora,
      horaTxt: h.texto,
      codigo: triple[1],
      imagenRemota: ""
    });
  });

  return hallazgos;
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

  for (const origen of ORIGENES) {
    try {
      const lista = await leerPagina(origen);
      console.log(`${origen.id}: ${lista.length} hallazgos`);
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
      console.warn(`Fallo ${origen.id}: ${e.message}`);
    }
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
}

ejecutar();
