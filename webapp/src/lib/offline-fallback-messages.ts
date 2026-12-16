// 离线兜底页（`sw.js` 里那段写死的 HTML）的文案表，构建时内联进 Service Worker。
// 值取自各语言表的同一键；加语言时这里要跟着加（有护栏核对）。
// 单列一份的理由：兜底页出现时语言包一个都没缓存，运行时无从加载 i18n。
import de from './i18n/locales/de.ts';
import en from './i18n/locales/en.ts';
import es from './i18n/locales/es.ts';
import fi from './i18n/locales/fi.ts';
import fr from './i18n/locales/fr.ts';
import it from './i18n/locales/it.ts';
import ja from './i18n/locales/ja.ts';
import ar from './i18n/locales/ar.ts';
import ru from './i18n/locales/ru.ts';
import sv from './i18n/locales/sv.ts';
import zhCN from './i18n/locales/zh-CN.ts';
import zhTW from './i18n/locales/zh-TW.ts';

/** 与各语言表里的键同名。 */
const MESSAGE_KEY = 'txt_pwa_offline_fallback';

export const OFFLINE_FALLBACK_MESSAGES: Record<string, string> = {
  en: en[MESSAGE_KEY],
  'zh-CN': zhCN[MESSAGE_KEY],
  'zh-TW': zhTW[MESSAGE_KEY],
  ru: ru[MESSAGE_KEY],
  es: es[MESSAGE_KEY],
  fi: fi[MESSAGE_KEY],
  de: de[MESSAGE_KEY],
  fr: fr[MESSAGE_KEY],
  it: it[MESSAGE_KEY],
  ja: ja[MESSAGE_KEY],
  ar: ar[MESSAGE_KEY],
  sv: sv[MESSAGE_KEY],
};
