const rxHora = /\b(\d{1,2}:\d{2})\s*(AM|PM)?\b/i;
const rxAnimal = /\b(00|\d{1,2})\s*[-–]\s*([A-Za-zÁÉÍÓÚáéíóúÑñ]{3,})/;
const rxTriple = /\b(\d{3})\b/;
// En leerPagina(): convierte $("body").text() en líneas limpias (split(/\n+/))
// y asocia cada hora hallada con el título previo y el par número-nombre o triple vecino.
// Además imprime console.log(origen.id, "html:", html.length, "items:", hallazgos.length).

