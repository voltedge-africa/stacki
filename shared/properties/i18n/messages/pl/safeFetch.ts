// Polish `safeFetch` strings. Held to English's keys by the compiler and to its placeholders by the parity test.
import type { CatalogOf } from '../../../../core/i18n/catalog';
import type { MessageKey } from '../en/safeFetch';

export const messages = {
  'safeFetch.badAddress': 'To nie jest kompletny adres internetowy. Sprawdź link i wklej go ponownie.',
  'safeFetch.badContentType.other': 'Ten link nie zwrócił danych, jakich oczekiwał Webstudio.',
  'safeFetch.badContentType.webPage': 'Ten link otwiera stronę internetową, a nie plik z danymi.',
  'safeFetch.badHeader': 'Klucz do tego linku zawiera znaki, których nie można wysłać. Sprawdź jego wartość w Ustawieniach.',
  'safeFetch.badRedirect': 'Ten link kieruje Webstudio w miejsce, do którego nie przejdzie. Użyj adresu docelowego.',
  'safeFetch.badResponse': 'Ta strona wysłała odpowiedź, której Webstudio nie potrafi odczytać.',
  'safeFetch.blockedAddress': 'Ten link prowadzi do tego komputera lub do sieci prywatnej, więc Webstudio go nie otworzy.',
  'safeFetch.blockedPort': 'Webstudio otwiera tylko linki na standardowym porcie bezpiecznym lub na porcie powyżej 1023.',
  'safeFetch.blockedScheme': 'Webstudio otwiera tylko bezpieczne linki zaczynające się od https://.',
  'safeFetch.busy': 'Webstudio pobiera teraz wiele rzeczy naraz. Spróbuj ponownie za chwilę.',
  'safeFetch.connectFailure': 'Nie udało się połączyć z tą stroną. Sprawdź link i to, czy komputer jest online.',
  'safeFetch.credentialsInAddress': 'Usuń nazwę użytkownika i hasło z linku. Klucz wyślij zamiast tego w nagłówku.',
  'safeFetch.dnsFailure': 'Webstudio nie znalazł tej strony. Sprawdź, czy w linku nie ma literówek.',
  'safeFetch.httpStatus': 'Ta strona odpowiedziała błędem ({status}).',
  'safeFetch.rateLimited': 'Webstudio zbyt często pytał tę stronę. Spróbuj ponownie za chwilę.',
  'safeFetch.timeout': 'Ta strona nie odpowiedziała w ciągu {seconds} s.',
  'safeFetch.tlsFailure': 'Nie udało się sprawdzić certyfikatu bezpieczeństwa tej strony, więc Webstudio jej nie otworzył.',
  'safeFetch.tooLarge': 'Ta odpowiedź jest większa niż {size}, a tyle Webstudio nie odczytuje.',
  'safeFetch.tooManyRedirects': 'Ten link przekierowuje zbyt wiele razy.',
} as const satisfies CatalogOf<MessageKey>;
