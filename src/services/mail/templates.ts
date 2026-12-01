/**
 * 邮件模板。每个模板输出三件套：主题、纯文本正文、HTML 正文。
 *
 * 纯文本不是可选项：部分客户端（以及可访问性工具）只读 `text/plain`，
 * 而且它是 HTML 被拦截时的兜底。两者必须表达同样的信息。
 */
import type { MailCopy, NotificationEventKey } from './locales/en';
import { mailCodeBlock, mailDetailBlock, mailParagraph, renderMailLayout } from './layout';

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

export interface TestMailInput {
  host: string;
  port: number;
  encryption: 'implicit' | 'starttls';
  sentAt: Date;
}

export interface VerificationMailInput {
  code: string;
  expiresAt: Date;
}

export interface NotificationMailInput {
  /**
   * 发生了什么。取值是**语言包里的固定枚举**（`NotificationEventKey`），
   * 不是任意字符串 —— 正文里不能出现调用方拼出来的内容。
   */
  event: NotificationEventKey;
  occurredAt: Date;
  /** 来源 IP；拿不到时省略该行。 */
  ip?: string | null;
  /** 设备名（客户端自报）；与 `deviceType` 一起显示「设备 / 类型」两行。 */
  deviceName?: string | null;
  /** Bitwarden 的 `DeviceType` 数字；未定义的类型不显示「类型」行。 */
  deviceType?: number | null;
  /** 该设备是否首次出现（决定要不要缀「（新）」） */
  deviceIsNew?: boolean;
  /** 国家/地区码（ISO 3166-1 alpha-2），**渲染时**按 `context.locale` 本地化；拿不到时省略该行。 */
  location?: string | null;
  /** 该地区是否首次出现 */
  locationIsNew?: boolean;
}

/** 渲染选项：语言与时区都来自**收件人偏好**，不是写死的。 */
export interface MailRenderContext {
  locale?: string;
  /** IANA 时区名；决定正文里时间的显示时区 */
  timezone?: string;
  /** 哪一项用的是回退值 —— 模板据此在正文追加提示句（见 `preferencesNoteFor`） */
  preferencesUnset?: { locale: boolean; timezone: boolean };
}

/**
 * 邮件时间的回退时区（收件人未设定时）。
 *
 * 定义在本文件而不是 `mail-settings.ts`：那边已经 import `./mail`，反向依赖会形成循环。
 */
export const DEFAULT_MAIL_TIMEZONE = 'UTC';

/**
 * 按指定时区格式化时间。
 *
 * 刻意**不带**时区标识（如 `GMT+8`）：时区取自收件人自己的偏好，再标一遍只是噪声。
 * 时区名非法时回退 UTC（外层已校验过，这里是二道防线）。
 */
export function formatMailTime(date: Date, timezone?: string): string {
  const zone = String(timezone || '').trim() || DEFAULT_MAIL_TIMEZONE;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const pick = (type: string): string => parts.find((part) => part.type === type)?.value || '';
    return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`;
  } catch {
    return `${date.toISOString().slice(0, 16).replace('T', ' ')} ${DEFAULT_MAIL_TIMEZONE}`;
  }
}

/** `{timezone}` 用实际回退值填充，免得常量改了文案却不变。 */
function fillTimezonePlaceholder(template: string): string {
  return template.replace('{timezone}', DEFAULT_MAIL_TIMEZONE);
}

/**
 * 收件人尚未设定偏好时的提示句；没有缺项则返回 `null`。
 *
 * 三选一：只缺语言 ⇒ `locale`；只缺时区 ⇒ `timezone`；两个都缺 ⇒ `both`。
 * `locale` / `both` **只可能是英文**：语言未设定 ⇒ 邮件用默认语言（英文）渲染 ⇒
 * 其余 9 个语言包只需提供 `timezone`（接口里那两项可选）。
 * 这里仍写兜底链，避免将来只填一部分时渲染出空行。
 */
function preferencesNoteFor(
  copy: MailCopy,
  unset?: MailRenderContext['preferencesUnset']
): string | null {
  if (!unset) return null;
  const note = copy.preferencesNote;
  if (unset.locale && unset.timezone) return fillTimezonePlaceholder(note.both ?? note.locale ?? note.timezone);
  if (unset.locale) return fillTimezonePlaceholder(note.locale ?? note.timezone);
  if (unset.timezone) return fillTimezonePlaceholder(note.timezone);
  return null;
}

/** `{event}` 用 `events` 里对应的短句填充。 */
function fillEventPlaceholder(template: string, eventLabel: string): string {
  return template.replace('{event}', eventLabel);
}

/** 测试邮件：证明发信链路可用，并回显本次使用的连接参数。 */
export function renderTestMail(
  copy: MailCopy,
  input: TestMailInput,
  context: MailRenderContext = {}
): RenderedMail {
  const locale = context.locale;
  // 协议名保持英文：它在各国界面里也是这么写的
  const encryption = input.encryption === 'implicit' ? 'Implicit TLS' : 'STARTTLS';
  const sentAt = formatMailTime(input.sentAt, context.timezone);
  const preferencesNote = preferencesNoteFor(copy, context.preferencesUnset);
  const rows: Array<[string, string]> = [
    [copy.test.labels.server, `${input.host}:${input.port}`],
    [copy.test.labels.encryption, encryption],
    [copy.test.labels.sentAt, sentAt],
  ];

  return {
    subject: copy.test.subject,
    html: renderMailLayout({
      brand: copy.brand,
      lang: locale,
      heading: copy.test.heading,
      bodyHtml:
        mailParagraph(copy.test.intro) +
        mailDetailBlock(copy.test.detailsTitle, rows) +
        mailParagraph(copy.test.outro, { muted: true }) +
        (preferencesNote ? mailParagraph(preferencesNote, { muted: true }) : ''),
      footer: copy.footer,
    }),
    text: [
      copy.test.heading,
      '',
      copy.test.intro,
      '',
      `${copy.test.detailsTitle}:`,
      ...rows.map(([label, value]) => `- ${label}: ${value}`),
      '',
      copy.test.outro,
      ...(preferencesNote ? ['', preferencesNote] : []),
      '',
      copy.footer,
    ].join('\n'),
  };
}

/** 邮箱验证码邮件。码是唯一需要用户动手的东西，正文里给它最高视觉权重。 */
export function renderVerificationMail(
  copy: MailCopy,
  input: VerificationMailInput,
  context: MailRenderContext = {}
): RenderedMail {
  const expiresAt = formatMailTime(input.expiresAt, context.timezone);
  const expiryLine = `${copy.verification.expiresLabel} ${expiresAt}`;
  const preferencesNote = preferencesNoteFor(copy, context.preferencesUnset);

  return {
    subject: copy.verification.subject,
    html: renderMailLayout({
      brand: copy.brand,
      lang: context.locale,
      heading: copy.verification.heading,
      bodyHtml:
        mailParagraph(copy.verification.intro) +
        mailCodeBlock(copy.verification.codeLabel, input.code) +
        mailParagraph(expiryLine, { muted: true }) +
        mailParagraph(copy.verification.outro, { muted: true }) +
        (preferencesNote ? mailParagraph(preferencesNote, { muted: true }) : ''),
      footer: copy.footer,
    }),
    text: [
      copy.verification.heading,
      '',
      copy.verification.intro,
      '',
      `${copy.verification.codeLabel}: ${input.code}`,
      expiryLine,
      '',
      copy.verification.outro,
      ...(preferencesNote ? ['', preferencesNote] : []),
      '',
      copy.footer,
    ].join('\n'),
  };
}

/**
 * 邮箱变更验证码：收件人是**新**地址（唯一允许发往「尚未验证地址」的邮件）。
 *
 * 与 `verification` 分开：后者验证当前邮箱归属，本函证明新地址属于你。
 * 管理员预置路径**不发本邮件** —— 码由管理员线下交付。
 */
export function renderChangeEmailMail(
  copy: MailCopy,
  input: VerificationMailInput,
  context: MailRenderContext = {}
): RenderedMail {
  const expiresAt = formatMailTime(input.expiresAt, context.timezone);
  const expiryLine = `${copy.emailChange.expiresLabel} ${expiresAt}`;
  const preferencesNote = preferencesNoteFor(copy, context.preferencesUnset);

  return {
    subject: copy.emailChange.subject,
    html: renderMailLayout({
      brand: copy.brand,
      lang: context.locale,
      heading: copy.emailChange.heading,
      bodyHtml:
        mailParagraph(copy.emailChange.intro) +
        mailCodeBlock(copy.emailChange.codeLabel, input.code) +
        mailParagraph(expiryLine, { muted: true }) +
        mailParagraph(copy.emailChange.outro, { muted: true }) +
        (preferencesNote ? mailParagraph(preferencesNote, { muted: true }) : ''),
      footer: copy.footer,
    }),
    text: [
      copy.emailChange.heading,
      '',
      copy.emailChange.intro,
      '',
      `${copy.emailChange.codeLabel}: ${input.code}`,
      expiryLine,
      '',
      copy.emailChange.outro,
      ...(preferencesNote ? ['', preferencesNote] : []),
      '',
      copy.footer,
    ].join('\n'),
  };
}

/** 邮件两步登录的登录挑战码。与验证码邮件同构，但文案与语义不同（登录 vs 验证邮箱归属）。 */
export function renderTwoFactorMail(
  copy: MailCopy,
  input: VerificationMailInput,
  context: MailRenderContext = {}
): RenderedMail {
  const expiresAt = formatMailTime(input.expiresAt, context.timezone);
  const expiryLine = `${copy.twoFactor.expiresLabel} ${expiresAt}`;
  const preferencesNote = preferencesNoteFor(copy, context.preferencesUnset);

  return {
    subject: copy.twoFactor.subject,
    html: renderMailLayout({
      brand: copy.brand,
      lang: context.locale,
      heading: copy.twoFactor.heading,
      bodyHtml:
        mailParagraph(copy.twoFactor.intro) +
        mailCodeBlock(copy.twoFactor.codeLabel, input.code) +
        mailParagraph(expiryLine, { muted: true }) +
        mailParagraph(copy.twoFactor.outro, { muted: true }) +
        (preferencesNote ? mailParagraph(preferencesNote, { muted: true }) : ''),
      footer: copy.footer,
    }),
    text: [
      copy.twoFactor.heading,
      '',
      copy.twoFactor.intro,
      '',
      `${copy.twoFactor.codeLabel}: ${input.code}`,
      expiryLine,
      '',
      copy.twoFactor.outro,
      ...(preferencesNote ? ['', preferencesNote] : []),
      '',
      copy.footer,
    ].join('\n'),
  };
}

/**
 * Send 邮箱 OTP 邮件。
 *
 * 与其他验证码邮件同构，但**不应当在正文里拉「偏好未设定」提示句** ——
 * 收件人往往是**外部邮箱**（不是本服务用户），提示他「未设定时区」很莫名其妙。
 * 调用方不传 `preferencesUnset` 即可（详见 `sends-public.ts` 的调用处）。
 */
export function renderSendOtpMail(
  copy: MailCopy,
  input: VerificationMailInput,
  context: MailRenderContext = {}
): RenderedMail {
  const expiresAt = formatMailTime(input.expiresAt, context.timezone);
  const expiryLine = `${copy.sendOtp.expiresLabel} ${expiresAt}`;
  const preferencesNote = preferencesNoteFor(copy, context.preferencesUnset);

  return {
    subject: copy.sendOtp.subject,
    html: renderMailLayout({
      brand: copy.brand,
      lang: context.locale,
      heading: copy.sendOtp.heading,
      bodyHtml:
        mailParagraph(copy.sendOtp.intro) +
        mailCodeBlock(copy.sendOtp.codeLabel, input.code) +
        mailParagraph(expiryLine, { muted: true }) +
        mailParagraph(copy.sendOtp.outro, { muted: true }) +
        (preferencesNote ? mailParagraph(preferencesNote, { muted: true }) : ''),
      footer: copy.footer,
    }),
    text: [
      copy.sendOtp.heading,
      '',
      copy.sendOtp.intro,
      '',
      `${copy.sendOtp.codeLabel}: ${input.code}`,
      expiryLine,
      '',
      copy.sendOtp.outro,
      ...(preferencesNote ? ['', preferencesNote] : []),
      '',
      copy.footer,
    ].join('\n'),
  };
}

/**
 * 新设备验证（NDV）邮件：陌生设备登录的拦截码。
 *
 * 收件人必然已验证邮箱（调用方已过发信门禁）⇒ 正文**不拉**「偏好未设定」提示句。
 */
export function renderNewDeviceVerificationMail(
  copy: MailCopy,
  input: VerificationMailInput,
  context: MailRenderContext = {}
): RenderedMail {
  const expiresAt = formatMailTime(input.expiresAt, context.timezone);
  const expiryLine = `${copy.newDeviceVerification.expiresLabel} ${expiresAt}`;

  return {
    subject: copy.newDeviceVerification.subject,
    html: renderMailLayout({
      brand: copy.brand,
      lang: context.locale,
      heading: copy.newDeviceVerification.heading,
      bodyHtml:
        mailParagraph(copy.newDeviceVerification.intro) +
        mailCodeBlock(copy.newDeviceVerification.codeLabel, input.code) +
        mailParagraph(expiryLine, { muted: true }) +
        mailParagraph(copy.newDeviceVerification.outro, { muted: true }),
      footer: copy.footer,
    }),
    text: [
      copy.newDeviceVerification.heading,
      '',
      copy.newDeviceVerification.intro,
      '',
      `${copy.newDeviceVerification.codeLabel}: ${input.code}`,
      expiryLine,
      '',
      copy.newDeviceVerification.outro,
      '',
      copy.footer,
    ].join('\n'),
  };
}

/** User Verification 的邮箱码（`request-otp` / `verify-otp`）：敏感操作的二次确认，不是登录。 */
export function renderUserVerificationMail(
  copy: MailCopy,
  input: VerificationMailInput,
  context: MailRenderContext = {}
): RenderedMail {
  const expiresAt = formatMailTime(input.expiresAt, context.timezone);
  const expiryLine = `${copy.userVerification.expiresLabel} ${expiresAt}`;

  return {
    subject: copy.userVerification.subject,
    html: renderMailLayout({
      brand: copy.brand,
      lang: context.locale,
      heading: copy.userVerification.heading,
      bodyHtml:
        mailParagraph(copy.userVerification.intro) +
        mailCodeBlock(copy.userVerification.codeLabel, input.code) +
        mailParagraph(expiryLine, { muted: true }) +
        mailParagraph(copy.userVerification.outro, { muted: true }),
      footer: copy.footer,
    }),
    text: [
      copy.userVerification.heading,
      '',
      copy.userVerification.intro,
      '',
      `${copy.userVerification.codeLabel}: ${input.code}`,
      expiryLine,
      '',
      copy.userVerification.outro,
      '',
      copy.footer,
    ].join('\n'),
  };
}

/** 主密码提示邮件。**无提示时也发信**（防枚举，见 `MailCopy.passwordHint`）。 */export function renderPasswordHintMail(
  copy: MailCopy,
  input: { hint: string | null },
  context: MailRenderContext = {}
): RenderedMail {
  const preferencesNote = preferencesNoteFor(copy, context.preferencesUnset);
  const hasHint = !!input.hint;

  return {
    subject: copy.passwordHint.subject,
    html: renderMailLayout({
      brand: copy.brand,
      lang: context.locale,
      heading: copy.passwordHint.heading,
      bodyHtml:
        mailParagraph(copy.passwordHint.intro) +
        (hasHint
          ? mailCodeBlock(copy.passwordHint.hintLabel, input.hint as string)
          : mailParagraph(copy.passwordHint.noHint, { muted: true })) +
        mailParagraph(copy.passwordHint.outro, { muted: true }) +
        (preferencesNote ? mailParagraph(preferencesNote, { muted: true }) : ''),
      footer: copy.footer,
    }),
    text: [
      copy.passwordHint.heading,
      '',
      copy.passwordHint.intro,
      '',
      hasHint ? `${copy.passwordHint.hintLabel}: ${input.hint}` : copy.passwordHint.noHint,
      '',
      copy.passwordHint.outro,
      ...(preferencesNote ? ['', preferencesNote] : []),
      '',
      copy.footer,
    ].join('\n'),
  };
}

/**
 * 由管理员发起的事件：此时用户可能已经登不进去了，
 * 「改主密码、检查已授权设备」是做不到的建议。
 */
const ADMIN_INITIATED_EVENTS: ReadonlySet<NotificationEventKey> = new Set([  'account_disabled',
  'account_deleted',
]);

/**
 * 国家/地区码 → 本地化名称。
 *
 * 用 `Intl.DisplayNames` 免掉 250 个国家 × 10 语言的文案表；
 * 认不出就退回显示代码本身 —— 邮件不能因为一个地区名解析不出来就不发。
 */
function formatLocation(country: string, locale?: string): string {
  try {
    return new Intl.DisplayNames([locale || 'en'], { type: 'region' }).of(country) ?? country;
  } catch {
    return country;
  }
}

/** 新出现的信息缀上标记（`newMarker` 自带各语言需要的间距）。 */
function withNewMarker(copy: MailCopy, value: string, isNew?: boolean): string {
  return isNew ? `${value}${copy.notifications.newMarker}` : value;
}

/**
 * Bitwarden 的 `DeviceType` 数字 → 界面文案。
 *
 * 键名与粒度都对齐网页端设备管理页（`SecurityDevicesPage.mapDeviceTypeName`）：
 * 两处用同一个词，用户才不会以为是两回事。
 * 未定义的类型返回 `null` —— 此时不显示「类型」行，也不要退化成「类型 16」。
 */
function deviceTypeLabel(type: number | null | undefined, copy: MailCopy): string | null {
  const types = copy.notifications.deviceTypes;
  switch (type) {
    case 0: return types.android;
    case 1: return types.ios;
    case 2: return types.chromeExtension;
    case 3: return types.firefoxExtension;
    case 4: return types.operaExtension;
    case 5: return types.edgeExtension;
    case 6: return types.windowsDesktop;
    case 7: return types.macosDesktop;
    case 8: return types.linuxDesktop;
    case 9: return types.chromeBrowser;
    case 10: return types.firefoxBrowser;
    case 11: return types.operaBrowser;
    case 12: return types.edgeBrowser;
    case 13: return types.ieBrowser;
    case 14: return types.web;
    default: return null;
  }
}

/** 安全通知：只描述「发生了什么 + 时间 + IP」，不含保管库内容或用户可控文本。 */
export function renderNotificationMail(
  copy: MailCopy,
  input: NotificationMailInput,
  context: MailRenderContext = {}
): RenderedMail {
  // 类型上 `events` 不会缺键，这里是二道防线：宁可显示键名，也不要渲染出 `undefined`
  const eventLabel = copy.notifications.events[input.event] || input.event;
  const preferencesNote = preferencesNoteFor(copy, context.preferencesUnset);
  const disclaimer = ADMIN_INITIATED_EVENTS.has(input.event)
    ? copy.notifications.adminDisclaimer
    : copy.notifications.disclaimer;
  const rows: Array<[string, string]> = [
    [copy.notifications.labels.time, formatMailTime(input.occurredAt, context.timezone)],
  ];
  if (input.ip) rows.push([copy.notifications.labels.ip, input.ip]);
  if (input.deviceName) {
    rows.push([
      copy.notifications.labels.device,
      withNewMarker(copy, input.deviceName, input.deviceIsNew),
    ]);
  }
  const typeLabel = deviceTypeLabel(input.deviceType, copy);
  if (typeLabel) rows.push([copy.notifications.labels.type, typeLabel]);
  if (input.location) {
    rows.push([
      copy.notifications.labels.location,
      withNewMarker(copy, formatLocation(input.location, context.locale), input.locationIsNew),
    ]);
  }

  return {
    subject: fillEventPlaceholder(copy.notifications.subject, eventLabel),
    html: renderMailLayout({
      brand: copy.brand,
      lang: context.locale,
      heading: fillEventPlaceholder(copy.notifications.heading, eventLabel),
      bodyHtml:
        mailParagraph(copy.notifications.intro) +
        mailDetailBlock(copy.notifications.detailsTitle, rows) +
        mailParagraph(disclaimer, { muted: true }) +
        (preferencesNote ? mailParagraph(preferencesNote, { muted: true }) : ''),
      footer: copy.footer,
    }),
    text: [
      fillEventPlaceholder(copy.notifications.heading, eventLabel),
      '',
      copy.notifications.intro,
      '',
      `${copy.notifications.detailsTitle}:`,
      ...rows.map(([label, value]) => `- ${label}: ${value}`),
      '',
      disclaimer,
      ...(preferencesNote ? ['', preferencesNote] : []),
      '',
      copy.footer,
    ].join('\n'),
  };
}
