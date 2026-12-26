// Japanese `safeFetch` strings. Held to English's keys by the compiler and to its placeholders by the parity test.
import type { CatalogOf } from '../../../../core/i18n/catalog';
import type { MessageKey } from '../en/safeFetch';

export const messages = {
  'safeFetch.badAddress': '完全なWebアドレスではありません。リンクを確認して、もう一度貼り付けてください。',
  'safeFetch.badContentType.other': 'このリンクからは、Webstudioが想定する種類のデータが返ってきませんでした。',
  'safeFetch.badContentType.webPage': 'このリンクはデータファイルではなく、Webページを開きます。',
  'safeFetch.badHeader': 'このリンクのキーに、送信できない文字が含まれています。設定で値を確認してください。',
  'safeFetch.badRedirect': 'このリンクは、Webstudioが追跡しない場所へ転送します。代わりに最終的なアドレスを使ってください。',
  'safeFetch.badResponse': 'そのWebサイトから、Webstudioが読み取れない応答が返ってきました。',
  'safeFetch.blockedAddress': 'このリンクはこのコンピューターまたはプライベートネットワークを指しているため、Webstudioは開きません。',
  'safeFetch.blockedPort': 'Webstudioが開くのは、標準のセキュアポートか、1023より大きいポートのリンクだけです。',
  'safeFetch.blockedScheme': 'Webstudioが開くのは、https://で始まる安全なリンクだけです。',
  'safeFetch.busy': 'Webstudioが一度に多くを取得しています。少し待ってからもう一度お試しください。',
  'safeFetch.connectFailure': 'そのWebサイトに接続できませんでした。リンクと、このコンピューターがオンラインかどうかを確認してください。',
  'safeFetch.credentialsInAddress': 'リンクからユーザー名とパスワードを削除してください。キーはヘッダーとして送信します。',
  'safeFetch.dnsFailure': 'そのWebサイトが見つかりませんでした。リンクに入力ミスがないか確認してください。',
  'safeFetch.httpStatus': 'そのWebサイトがエラー（{status}）を返しました。',
  'safeFetch.rateLimited': 'Webstudioがそのウェブサイトに何度もリクエストしすぎました。少し待ってからもう一度お試しください。',
  'safeFetch.timeout': 'そのWebサイトは{seconds}秒以内に応答しませんでした。',
  'safeFetch.tlsFailure': 'そのWebサイトのセキュリティ証明書を確認できなかったため、Webstudioは開きませんでした。',
  'safeFetch.tooLarge': '応答が{size}を超えており、Webstudioが読み込める上限を超えています。',
  'safeFetch.tooManyRedirects': 'このリンクは転送の回数が多すぎます。',
} as const satisfies CatalogOf<MessageKey>;
