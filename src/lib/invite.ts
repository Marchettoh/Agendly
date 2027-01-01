/** WhatsApp apre la chat con il messaggio già scritto (app su telefono, web su computer). */
export function whatsappUrl(text: string, url: string): string {
  return `https://wa.me/?text=${encodeURIComponent(`${text}: ${url}`)}`;
}
