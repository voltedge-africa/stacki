// Indonesian `safeFetch` strings. Held to English's keys by the compiler and to its placeholders by the parity test.
import type { CatalogOf } from '../../../../core/i18n/catalog';
import type { MessageKey } from '../en/safeFetch';

export const messages = {
  'safeFetch.badAddress': 'Itu bukan alamat web yang lengkap. Periksa tautannya, lalu tempel lagi.',
  'safeFetch.badContentType.other': 'Tautan itu tidak mengembalikan jenis data yang diharapkan Webstudio.',
  'safeFetch.badContentType.webPage': 'Tautan itu membuka halaman web, bukan file data.',
  'safeFetch.badHeader': 'Kunci untuk tautan ini berisi karakter yang tidak bisa dikirim. Periksa nilainya di Pengaturan.',
  'safeFetch.badRedirect': 'Tautan itu mengarahkan Webstudio ke tempat yang tidak akan diikutinya. Gunakan alamat akhirnya saja.',
  'safeFetch.badResponse': 'Situs web itu mengirim balasan yang tidak bisa dibaca Webstudio.',
  'safeFetch.blockedAddress': 'Tautan itu mengarah ke komputer ini atau jaringan pribadi, jadi Webstudio tidak akan membukanya.',
  'safeFetch.blockedPort': 'Webstudio hanya membuka tautan di port aman standar, atau di port di atas 1023.',
  'safeFetch.blockedScheme': 'Webstudio hanya membuka tautan aman yang diawali https://.',
  'safeFetch.busy': 'Webstudio sedang mengambil terlalu banyak sekaligus. Coba lagi sebentar lagi.',
  'safeFetch.connectFailure': 'Tidak bisa menjangkau situs web itu. Periksa tautannya, dan pastikan komputer ini online.',
  'safeFetch.credentialsInAddress': 'Hapus nama pengguna dan kata sandi dari tautan. Kirim kunci sebagai header.',
  'safeFetch.dnsFailure': 'Webstudio tidak menemukan situs web itu. Periksa tautannya kalau ada salah ketik.',
  'safeFetch.httpStatus': 'Situs web itu menjawab dengan error ({status}).',
  'safeFetch.rateLimited': 'Webstudio terlalu sering meminta ke situs web itu. Coba lagi sebentar lagi.',
  'safeFetch.timeout': 'Situs web itu tidak menjawab dalam {seconds} detik.',
  'safeFetch.tlsFailure': 'Sertifikat keamanan situs web itu tidak bisa diperiksa, jadi Webstudio tidak membukanya.',
  'safeFetch.tooLarge': 'Balasan itu lebih besar dari {size}, melebihi batas baca Webstudio.',
  'safeFetch.tooManyRedirects': 'Tautan itu mengalihkan terlalu sering.',
} as const satisfies CatalogOf<MessageKey>;
