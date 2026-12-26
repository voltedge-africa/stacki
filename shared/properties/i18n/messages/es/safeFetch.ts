// Spanish `safeFetch` strings. Held to English's keys by the compiler and to its placeholders by the parity test.
import type { CatalogOf } from '../../../../core/i18n/catalog';
import type { MessageKey } from '../en/safeFetch';

export const messages = {
  'safeFetch.badAddress': 'Esa no es una dirección web completa. Revisa el enlace y pégalo de nuevo.',
  'safeFetch.badContentType.other': 'Ese enlace no devolvió el tipo de datos que Webstudio esperaba.',
  'safeFetch.badContentType.webPage': 'Ese enlace abre una página web, no un archivo de datos.',
  'safeFetch.badHeader': 'Una clave de este enlace tiene caracteres que no se pueden enviar. Revisa su valor en Ajustes.',
  'safeFetch.badRedirect': 'Ese enlace lleva a Webstudio a un sitio que no va a seguir. Usa la dirección final.',
  'safeFetch.badResponse': 'Ese sitio web envió una respuesta que Webstudio no pudo leer.',
  'safeFetch.blockedAddress': 'Ese enlace apunta a este ordenador o a una red privada, así que Webstudio no lo abrirá.',
  'safeFetch.blockedPort': 'Webstudio solo abre enlaces en el puerto seguro estándar o en un puerto superior a 1023.',
  'safeFetch.blockedScheme': 'Webstudio solo abre enlaces seguros que empiezan por https://.',
  'safeFetch.busy': 'Webstudio está obteniendo muchas cosas a la vez. Inténtalo de nuevo en un momento.',
  'safeFetch.connectFailure': 'No se pudo acceder a ese sitio web. Revisa el enlace y que este ordenador tenga conexión.',
  'safeFetch.credentialsInAddress': 'Quita el nombre de usuario y la contraseña del enlace. Envía una clave en un encabezado.',
  'safeFetch.dnsFailure': 'Webstudio no encontró ese sitio web. Revisa que el enlace no tenga errores de escritura.',
  'safeFetch.httpStatus': 'Ese sitio web respondió con un error ({status}).',
  'safeFetch.rateLimited': 'Webstudio consultó ese sitio web demasiadas veces. Inténtalo de nuevo en un momento.',
  'safeFetch.timeout': 'Ese sitio web no respondió en {seconds} segundos.',
  'safeFetch.tlsFailure': 'No se pudo comprobar el certificado de seguridad de ese sitio web, así que Webstudio no lo abrió.',
  'safeFetch.tooLarge': 'Esa respuesta es mayor que {size}, más de lo que Webstudio lee.',
  'safeFetch.tooManyRedirects': 'Ese enlace redirige demasiadas veces.',
} as const satisfies CatalogOf<MessageKey>;
