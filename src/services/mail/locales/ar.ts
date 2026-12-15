/**
 * 邮件模板的阿拉伯语文案。
 *
 * 与 `en.ts` 同结构；`preferencesNote` 只需 `timezone`（`locale` / `both` 仅英文可达，见 en.ts 说明）。
 */
import type { MailCopy } from './en';

const ar: MailCopy = {
  brand: 'NodeWarden',
  test: {
    subject: 'اختبار NodeWarden SMTP',
    heading: 'إعدادات البريد تعمل',
    intro: 'أُرسلت هذه الرسالة من NodeWarden للتأكد من أن البريد الصادر مُكوَّن بشكل صحيح.',
    detailsTitle: 'تفاصيل الاتصال',
    labels: { server: 'الخادم', encryption: 'التشفير', sentAt: 'أُرسل في' },
    outro: 'إذا لم تكن تتوقع هذه الرسالة، فقد غيّر شخص لديه صلاحية مسؤول إعدادات البريد.',
  },
  passwordHint: {
    subject: 'تلميح كلمة المرور الرئيسية في NodeWarden',
    heading: 'تلميح كلمة المرور الرئيسية',
    intro: 'طلبت تلميح كلمة المرور الرئيسية المحفوظ في حسابك على NodeWarden.',
    hintLabel: 'التلميح',
    noHint: 'لا يوجد تلميح لكلمة المرور الرئيسية محفوظ لهذا الحساب.',
    outro: 'إذا لم تطلب هذا، فتجاهل هذه الرسالة. لا تُرسل كلمة المرور الرئيسية عبر البريد الإلكتروني أبدًا.',
  },
  verification: {
    subject: 'تحقق من عنوان بريدك الإلكتروني في NodeWarden',
    heading: 'أكّد عنوان بريدك الإلكتروني',
    intro: 'أدخل هذا الرمز في NodeWarden لتأكيد أن هذا العنوان يخصك. لا تُرسل إشعارات الأمان إلا إلى عنوان مؤكد.',
    codeLabel: 'رمز التحقق',
    expiresLabel: 'تنتهي صلاحية هذا الرمز في',
    outro: 'إذا لم تطلب هذا، فتجاهل هذه الرسالة. يبقى عنوانك غير مؤكد ولن تُرسل أي إشعارات.',
  },
  twoFactor: {
    subject: 'رمز تسجيل الدخول إلى NodeWarden',
    heading: 'أكّد تسجيل الدخول',
    intro: 'أدخل هذا الرمز لإتمام تسجيل الدخول إلى NodeWarden. لا يُطلب إلا لمحاولة تسجيل الدخول هذه.',
    codeLabel: 'رمز تسجيل الدخول',
    expiresLabel: 'تنتهي صلاحية هذا الرمز في',
    outro: 'إذا لم تحاول تسجيل الدخول، فقد يكون شخص آخر يملك كلمة مرورك الرئيسية. غيّرها وراجع جلساتك النشطة.',
  },
  sendOtp: {
    subject: 'رمز التحقق لـ Send في NodeWarden',
    heading: 'رمز التحقق لـ Send',
    intro: 'تمت مشاركة Send من NodeWarden مع عنوان البريد الإلكتروني هذا. أدخل هذا الرمز لفتحه.',
    codeLabel: 'رمز التحقق',
    expiresLabel: 'تنتهي صلاحية هذا الرمز في',
    outro: 'إذا لم تكن تتوقع هذا، فتجاهل هذه الرسالة ولا تشارك الرمز مع أي شخص.',
  },
  newDeviceVerification: {
    subject: 'رمز التحقق من الجهاز الجديد في NodeWarden',
    heading: 'تحقق من هذا الجهاز',
    intro: 'سجّل شخص ما الدخول إلى حسابك على NodeWarden من جهاز لم يُستخدم من قبل. أدخل هذا الرمز للسماح بذلك.',
    codeLabel: 'رمز التحقق',
    expiresLabel: 'تنتهي صلاحية هذا الرمز في',
    outro: 'إذا لم تكن أنت، فغيّر كلمة مرورك الرئيسية فورًا: شخص آخر يعرفها.',
  },
  userVerification: {
    subject: 'رمز التحقق في NodeWarden',
    heading: 'تحقق من هويتك',
    intro: 'أدخل هذا الرمز لتأكيد هذا الإجراء على حسابك في NodeWarden.',
    codeLabel: 'رمز التحقق',
    expiresLabel: 'تنتهي صلاحية هذا الرمز في',
    outro: 'إذا لم تطلب هذا، يمكنك تجاهل هذه الرسالة.',
  },
  emailChange: {
    subject: 'أكّد عنوان بريدك الإلكتروني الجديد في NodeWarden',
    heading: 'أكّد عنوان بريدك الإلكتروني الجديد',
    intro: 'أدخل هذا الرمز في NodeWarden لإتمام تغيير عنوان البريد الإلكتروني لحسابك إلى هذا العنوان.',
    codeLabel: 'رمز التحقق',
    expiresLabel: 'تنتهي صلاحية هذا الرمز في',
    outro: 'إذا لم تطلب تغيير عنوان بريدك الإلكتروني، فتجاهل هذه الرسالة: لن يتغير شيء ويبقى عنوانك الحالي مستخدمًا.',
  },
  notifications: {
    subject: 'تنبيه أمني: {event}',
    heading: 'تنبيه أمني: {event}',
    intro: 'أُجري تغيير على حسابك في NodeWarden. التفاصيل أدناه.',
    detailsTitle: 'التفاصيل',
    labels: { time: 'الوقت', ip: 'عنوان IP', device: 'الجهاز', type: 'النوع', location: 'الموقع' },
    disclaimer:
      'إذا لم تكن تتوقع هذا التغيير، فقد يكون شخص آخر لديه وصول إلى حسابك. '
      + 'غيّر كلمة مرورك الرئيسية وراجع أجهزتك المصرح بها الآن.',
    adminDisclaimer: 'إذا لم تكن تتوقع هذا التغيير، فاتصل بالمسؤول فورًا.',
    newMarker: ' (جديد)',
    deviceTypes: {
      android: 'Android',
      ios: 'iOS',
      chromeExtension: 'إضافة Chrome',
      firefoxExtension: 'إضافة Firefox',
      operaExtension: 'إضافة Opera',
      edgeExtension: 'إضافة Edge',
      windowsDesktop: 'Windows Desktop',
      macosDesktop: 'macOS Desktop',
      linuxDesktop: 'Linux Desktop',
      chromeBrowser: 'متصفح Chrome',
      firefoxBrowser: 'متصفح Firefox',
      operaBrowser: 'متصفح Opera',
      edgeBrowser: 'متصفح Edge',
      ieBrowser: 'متصفح IE',
      web: 'الويب',
    },
    events: {
      email_changed: 'تم تغيير عنوان البريد الإلكتروني',
      two_step_enabled: 'تم تفعيل تسجيل الدخول على خطوتين',
      two_step_disabled: 'تم تعطيل تسجيل الدخول على خطوتين',
      two_step_recovery_used: 'تم استخدام رمز استرداد تسجيل الدخول على خطوتين',
      api_key_created: 'تم إنشاء مفتاح API',
      api_key_rotated: 'تم تبديل مفتاح API',
      master_password_changed: 'تم تغيير كلمة المرور الرئيسية',
      account_disabled: 'تم تعطيل الحساب بواسطة مسؤول',
      account_deleted: 'تم حذف الحساب بواسطة مسؤول',
      new_sign_in: 'تسجيل دخول من جهاز أو موقع جديد',
      two_step_recovery_created: 'تم إنشاء رمز استرداد تسجيل الدخول على خطوتين',
      passkey_created: 'تم إنشاء مفتاح مرور لتسجيل الدخول',
      passkey_deleted: 'تم حذف مفتاح مرور لتسجيل الدخول',
    },
  },
  preferencesNote: {
    timezone:
      'ملاحظة: لم تحدد منطقة زمنية بعد، لذا تُعرض الأوقات أعلاه بتوقيت {timezone}. حدد منطقتك من الإعدادات → التفضيلات.',
  },
  footer: 'أُرسلت تلقائيًا من NodeWarden. لا تُراقب الردود على هذا العنوان.',
};

export default ar;
