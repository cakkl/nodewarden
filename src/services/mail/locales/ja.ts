/**
 * 邮件模板的日文文案。
 *
 * 与 `en.ts` 同结构；`preferencesNote` 只需 `timezone`（`locale` / `both` 仅英文可达，见 en.ts 说明）。
 */
import type { MailCopy } from './en';

const ja: MailCopy = {
  brand: 'NodeWarden',
  test: {
    subject: 'NodeWarden SMTP テスト',
    heading: 'メール設定は正しく動作しています',
    intro: 'このメッセージは、送信メールが正しく設定されているかを確認するために NodeWarden から送信されました。',
    detailsTitle: '接続の詳細',
    labels: { server: 'サーバー', encryption: '暗号化', sentAt: '送信日時' },
    outro: 'このメッセージに心当たりがない場合は、管理者権限を持つ誰かがメール設定を変更しています。',
  },
  passwordHint: {
    subject: 'NodeWarden のマスターパスワードのヒント',
    heading: 'マスターパスワードのヒント',
    intro: 'NodeWarden アカウントに保存されているマスターパスワードのヒントが要求されました。',
    hintLabel: 'ヒント',
    noHint: 'このアカウントにはマスターパスワードのヒントが保存されていません。',
    outro: '心当たりがない場合はこのメールを無視してください。マスターパスワードがメールで送信されることはありません。',
  },
  verification: {
    subject: 'NodeWarden のメールアドレスを確認してください',
    heading: 'メールアドレスを確認',
    intro: 'このアドレスがあなたのものであることを確認するため、NodeWarden でこのコードを入力してください。セキュリティ通知は確認済みのアドレスにのみ送信されます。',
    codeLabel: '確認コード',
    expiresLabel: 'このコードの有効期限',
    outro: '心当たりがない場合はこのメールを無視してください。アドレスは未確認のままで、通知は送信されません。',
  },
  twoFactor: {
    subject: 'NodeWarden のログインコード',
    heading: 'サインインを確認',
    intro: 'NodeWarden へのサインインを完了するため、このコードを入力してください。今回のサインインにのみ必要です。',
    codeLabel: 'ログインコード',
    expiresLabel: 'このコードの有効期限',
    outro: 'サインインを試みていない場合は、他の誰かがマスターパスワードを知っている可能性があります。パスワードを変更し、有効なセッションを確認してください。',
  },
  sendOtp: {
    subject: 'NodeWarden Send の確認コード',
    heading: 'Send の確認コード',
    intro: 'このメールアドレス宛に NodeWarden の Send が共有されました。開くにはこのコードを入力してください。',
    codeLabel: '確認コード',
    expiresLabel: 'このコードの有効期限',
    outro: '心当たりがない場合はこのメールを無視し、コードを誰とも共有しないでください。',
  },
  newDeviceVerification: {
    subject: 'NodeWarden の新しいデバイスの確認コード',
    heading: 'このデバイスを確認',
    intro: 'これまで使用されたことのないデバイスから NodeWarden アカウントにサインインがありました。許可するにはこのコードを入力してください。',
    codeLabel: '確認コード',
    expiresLabel: 'このコードの有効期限',
    outro: '心当たりがない場合は、直ちにマスターパスワードを変更してください。他の誰かがパスワードを知っています。',
  },
  userVerification: {
    subject: 'NodeWarden の確認コード',
    heading: '本人確認',
    intro: 'NodeWarden アカウントでのこの操作を確認するため、このコードを入力してください。',
    codeLabel: '確認コード',
    expiresLabel: 'このコードの有効期限',
    outro: '心当たりがない場合はこのメールを無視してかまいません。',
  },
  emailChange: {
    subject: '新しい NodeWarden のメールアドレスを確認してください',
    heading: '新しいメールアドレスを確認',
    intro: 'アカウントのメールアドレスをこのアドレスに変更するため、NodeWarden でこのコードを入力してください。',
    codeLabel: '確認コード',
    expiresLabel: 'このコードの有効期限',
    outro: 'メールアドレスの変更を依頼していない場合はこのメールを無視してください。何も変更されず、現在のアドレスが使われ続けます。',
  },
  notifications: {
    subject: 'セキュリティ通知: {event}',
    heading: 'セキュリティ通知: {event}',
    intro: 'NodeWarden アカウントに変更がありました。詳細は以下のとおりです。',
    detailsTitle: '詳細',
    labels: { time: '日時', ip: 'IP アドレス', device: 'デバイス', type: '種類', location: '場所' },
    disclaimer:
      '心当たりがない場合は、他の誰かがアカウントにアクセスしている可能性があります。'
      + '今すぐマスターパスワードを変更し、許可されたデバイスを確認してください。',
    adminDisclaimer: '心当たりがない場合は、直ちに管理者に連絡してください。',
    newMarker: '（新規）',
    deviceTypes: {
      android: 'Android',
      ios: 'iOS',
      chromeExtension: 'Chrome 拡張機能',
      firefoxExtension: 'Firefox 拡張機能',
      operaExtension: 'Opera 拡張機能',
      edgeExtension: 'Edge 拡張機能',
      windowsDesktop: 'Windows デスクトップ',
      macosDesktop: 'macOS デスクトップ',
      linuxDesktop: 'Linux デスクトップ',
      chromeBrowser: 'Chrome ブラウザー',
      firefoxBrowser: 'Firefox ブラウザー',
      operaBrowser: 'Opera ブラウザー',
      edgeBrowser: 'Edge ブラウザー',
      ieBrowser: 'IE ブラウザー',
      web: 'Web',
    },
    events: {
      email_changed: 'メールアドレスが変更されました',
      two_step_enabled: '二段階ログインが有効になりました',
      two_step_disabled: '二段階ログインが無効になりました',
      two_step_recovery_used: '二段階ログインのリカバリーコードが使用されました',
      api_key_created: 'API キーが作成されました',
      api_key_rotated: 'API キーが更新されました',
      master_password_changed: 'マスターパスワードが変更されました',
      account_disabled: '管理者がアカウントを無効化しました',
      account_deleted: '管理者がアカウントを削除しました',
      new_sign_in: '新しいデバイスまたは場所からのサインイン',
      two_step_recovery_created: '二段階ログインのリカバリーコードが作成されました',
      passkey_created: 'サインイン用パスキーが作成されました',
      passkey_deleted: 'サインイン用パスキーが削除されました',
    },
  },
  preferencesNote: {
    timezone:
      '注: タイムゾーンが未設定のため、上記の時刻は {timezone} で表示されています。設定 → 環境設定で設定してください。',
  },
  footer: 'このメールは NodeWarden から自動送信されています。このアドレスへの返信は確認されません。',
};

export default ja;
