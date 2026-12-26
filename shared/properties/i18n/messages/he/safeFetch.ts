// Hebrew `safeFetch` strings. Held to English's keys by the compiler and to its placeholders by the parity test.
import type { CatalogOf } from '../../../../core/i18n/catalog';
import type { MessageKey } from '../en/safeFetch';

export const messages = {
  'safeFetch.badAddress': 'זו לא כתובת אינטרנט שלמה. בדקו את הקישור והדביקו אותו שוב.',
  'safeFetch.badContentType.other': 'הקישור הזה לא החזיר את סוג הנתונים ש-Webstudio ציפה לו.',
  'safeFetch.badContentType.webPage': 'הקישור הזה פותח דף אינטרנט ולא קובץ נתונים.',
  'safeFetch.badHeader': 'במפתח של הקישור הזה יש תווים שאי אפשר לשלוח. בדקו את הערך שלו בהגדרות.',
  'safeFetch.badRedirect': 'הקישור הזה מפנה את Webstudio למקום שהוא לא יעקוב אחריו. השתמשו בכתובת הסופית במקום.',
  'safeFetch.badResponse': 'האתר הזה שלח תשובה ש-Webstudio לא הצליח לקרוא.',
  'safeFetch.blockedAddress': 'הקישור הזה מצביע על המחשב הזה או על רשת פרטית, ולכן Webstudio לא יפתח אותו.',
  'safeFetch.blockedPort': 'Webstudio פותח רק קישורים בפורט המאובטח הרגיל, או בפורט גבוה מ-1023.',
  'safeFetch.blockedScheme': 'Webstudio פותח רק קישורים מאובטחים שמתחילים ב-https://.',
  'safeFetch.busy': 'Webstudio מביא כרגע הרבה דברים בבת אחת. נסו שוב בעוד רגע.',
  'safeFetch.connectFailure': 'לא הצלחנו להגיע לאתר הזה. בדקו את הקישור ואת החיבור של המחשב לאינטרנט.',
  'safeFetch.credentialsInAddress': 'הסירו מהקישור את שם המשתמש והסיסמה. שלחו מפתח בכותרת במקום.',
  'safeFetch.dnsFailure': 'Webstudio לא מצא את האתר הזה. בדקו את הקישור לטעויות הקלדה.',
  'safeFetch.httpStatus': 'האתר הזה השיב בשגיאה ({status}).',
  'safeFetch.rateLimited': 'Webstudio פנה לאתר הזה בתדירות גבוהה מדי. נסו שוב בעוד רגע.',
  'safeFetch.timeout': 'האתר הזה לא השיב תוך {seconds} שניות.',
  'safeFetch.tlsFailure': 'לא ניתן היה לאמת את תעודת האבטחה של האתר הזה, ולכן Webstudio לא פתח אותו.',
  'safeFetch.tooLarge': 'התשובה הזו גדולה מ-{size}, וזה יותר ממה ש-Webstudio קורא.',
  'safeFetch.tooManyRedirects': 'הקישור הזה מפנה יותר מדי פעמים.',
} as const satisfies CatalogOf<MessageKey>;
