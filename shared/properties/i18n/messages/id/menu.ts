// Indonesian `menu` strings. Held to English's keys by the compiler and to its placeholders by the parity test.
import type { CatalogOf } from '../../../../core/i18n/catalog';
import type { MessageKey } from '../en/menu';

export const messages = {
  'menu.app.about': 'Tentang Voltedge Webstudio',
  'menu.app.hide': 'Sembunyikan Webstudio',
  'menu.app.hideOthers': 'Sembunyikan yang Lain',
  'menu.app.quit': 'Keluar dari Webstudio',
  'menu.app.services': 'Layanan',
  'menu.app.showAll': 'Tampilkan Semua',
  'menu.edit.copy': 'Salin',
  'menu.edit.copySelection': 'Salin Pilihan',
  'menu.edit.cut': 'Potong',
  'menu.edit.insertElement': 'Sisipkan Elemen…',
  'menu.edit.paste': 'Tempel',
  'menu.edit.redo': 'Ulangi',
  'menu.edit.selectAll': 'Pilih Semua',
  'menu.edit.title': 'Edit', // same
  'menu.edit.undo': 'Urungkan',
  'menu.file.checkForUpdates': 'Periksa Pembaruan…',
  'menu.file.closeProject': 'Tutup Proyek',
  'menu.file.closeWindow': 'Tutup Jendela',
  'menu.file.openProject': 'Buka Proyek…',
  'menu.file.quit': 'Keluar',
  'menu.file.settings': 'Pengaturan…',
  'menu.file.title': 'Berkas',
  'menu.view.actualSize': 'Ukuran Sebenarnya',
  'menu.view.forceReload': 'Segarkan Situs Penuh',
  'menu.view.fullScreen': 'Layar Penuh',
  'menu.view.reload': 'Segarkan Situs',
  'menu.view.reloadAllCode': 'Muat Ulang Webstudio',
  'menu.view.restartPreview': 'Mulai Ulang Pratinjau',
  'menu.view.title': 'Tampilan',
  'menu.view.toggleDevTools': 'Alat Pengembang',
  'menu.view.zoomIn': 'Perbesar',
  'menu.view.zoomOut': 'Perkecil',
  'menu.window.bringAllToFront': 'Bawa Semua ke Depan',
  'menu.window.close': 'Tutup',
  'menu.window.minimize': 'Minimalkan',
  'menu.window.title': 'Jendela',
  'menu.window.zoom': 'Zoom', // same
} as const satisfies CatalogOf<MessageKey>;
