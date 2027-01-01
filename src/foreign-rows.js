// Чужі рядки в новому тексті з PDF (#296): номер сторінки, відмітка про електронний підпис, маленькі цифри, що відірвалися від номерів.
// Правило одне: є ознака, що рядок чужий, — його пропущено, і про це сказано; ознака, що свій, — лишається; немає ознаки — «перевірте».

const NUM_ROW = /^\s*(\d{1,3})\s*$/u;
// «– 12 –», «Сторінка 12», «стор. 12 з 40» — номер сторінки видно з самого запису.
const PAGE_ROW = /^\s*(?:[-–—]\s*(\d{1,3})\s*[-–—]|(?:Сторінка|Стор\.|С\.)\s*(\d{1,3})(?:\s*(?:з|із|\/)\s*\d{1,3})?)\s*$/iu;
// «12 сайті держателя …» — номер сторінки, зшитий з першим рядком сторінки.
const GLUED = /^\s*(\d{1,3})\s+(?=[\p{L}«„“"(])/u;
const ENDED = /[.;:!?][»”"“)\s]*$/u;
// Після числа — те, що ним лічать: «12 місяців», «3 робочих днів», «1 січня». Таке число — слово самого тексту. З великої літери («12 Особа …») — уже нове речення.
const COUNTED = /^(?:(?:робоч|заробітн|календарн|банківськ|повн|перш|останн|неповн|навчальн|академічн|кубічн|квадратн|неоподатк|мінімальн|прожитков)\p{L}*\s+){0,2}(дн\p{L}*|день|доб\p{L}*|діб|тижн\p{L}*|тиждень|місяц\p{L}*|рік|рок\p{L}*|літ|год\p{L}*|хв\p{L}*|секунд\p{L}*|відсот\p{L}*|процент\p{L}*|гривн\p{L}*|гривень|копій\p{L}*|грн|тис\p{L}*|млн|мільйон\p{L}*|млрд|мільярд\p{L}*|євро|дол\p{L}*|ос[іо]б(?:а|и|і|у|ою|ам|ами|ах)?|люд\p{L}*|член\p{L}*|раз(?:и|ів|у|а|ами)?|штук\p{L}*|шт|од\p{L}*|примірник\p{L}*|аркуш\p{L}*|сторін\p{L}*|бал(?:а|и|ів|ами|ам|ах)?|кілограм\p{L}*|кг|мг|мл|грам\p{L}*|г(?!\)\s)|тонн\p{L}*|т|літр\p{L}*|л|метр\p{L}*|м|кв|куб|см|мм|км|кілометр\p{L}*|гектар\p{L}*|га|[кКМГ][вВ][тТ]|градус\p{L}*|груп\p{L}*|категор\p{L}*|клас\p{L}*|ступ\p{L}*|розмір\p{L}*|мінімум\p{L}*|плат|числ(?:а|о|ами)|працівник\p{L}*|екземпляр\p{L}*|копі(?:я|ї|ю|й|ям|ями|ях)|місц(?:е|я|ь|ями|ях)|ліж(?:ко|ка|ок)|посад(?:а|и)?|послуг(?:а|и)?|країн(?:а|и)?|голос(?:и|ів|ами)?|знак(?:и|ів|ами)?|символ\p{L}*|етап(?:и|ів|ами)?|поверх\p{L}*|рівн(?:я|і|ів|ями)|ранг(?:у|и|ів)|розряд(?:у|и|ів)|(?:санти|мілі|деци|мікро)метр\p{L}*|мілілітр\p{L}*|міліграм\p{L}*|(?:кіло|мега)(?:ват|вольт)\p{L}*|вольт|ампер|мкм|мкл|дм|січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня)(?![\p{L}'’ʼ])/u;
// Форма слова, яке лічать, має пасувати до числа: «12 місяців», «3 дні», «21 особа», а не «12 особа» чи «12 року».
const MANY = /(?:ів|їв|ей|ень|йок|ьох|ями|ами|ям|ам|ях|ах|ма)$|^(?:діб|годин|хвилин|секунд|осіб|штук|одиниць|сторінок|копій|місць|ліжок|посад|послуг|країн|числа|рівня|рангу|розряду|класу|групи|категорії|ступеня|кіловат|мегават|кіловольт|вольт|ампер|мкм|мкл|дм|кілограм|тонн|грам|груп|категорій|раз|літ|плат|євро|грн|тис|млн|млрд|шт|кг|мг|мл|г|т|л|м|кв|куб|см|мм|км|га|[кКМГ][вВ][тТ]|січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня)$/u;
const fits = (n, noun) => MANY.test(noun) || (n % 100 < 11 || n % 100 > 14) && (n % 10 === 1 || (n % 10 > 1 && n % 10 < 5 && /[иіїая]$/u.test(noun) && !/^(?:року|дня|місяця|тижня)$/u.test(noun)));
// «протягом 45» / «2» / «днів»: число для «днів» у реченні вже є, тож «2» — не воно.
const NUMERAL = /(?:\d|(?<!\p{L})(?:од(?:ин|на|не|ного|ної|нієї|ним)|дв(?:а|і|ох|ома)|тр(?:и|ьох|ьома)|чотир(?:и|ьох|ма)|п.?ят(?:ь|и|ьох)|шіст[ьи]|шест(?:и|ьох)|сім|семи|сьоми|вісім|восьми|дев.?ят[ьи]|десят[ьи]|\p{L}+(?:на)?дцят[ьи]|сорока?|ст[оа]|\p{L}+сот|(?:де)?кільк(?:а|ох)))$/iu;
const NAMED_NUMBER = /(?:№|(?<!\p{L})(?:(?:під)?(?:пункт|розділ)|частин|статт|статей|абзац|глав|додат|форм|груп|категорі|клас|рівн|позиці|граф|рядк|таблиц)\p{L}{0,4})\s*\d[\d\s,–-]*$/iu; // «за формою № 2» — не лічба
// «12 вуликів», «12 незалежних …» — родовий множини: число може бути й своїм.
const GENITIVE_MANY = /^(?!(?:цей|цих|тих|усіх|всіх|своїх|їх)(?!\p{L}))\p{Ll}{2,}(?:ів|їв|ей|ень|ань|их|іх)(?!\p{L})/u;
// Перед числом — слово, яке його чекає: «пункту» / «2», «пунктів 1 та» / «2», «не менше ніж» / «3». Прийменник («до» / «1 розгляду») — не таке слово.
const PLACE_WORD = /(?:^|[^\p{L}])(?:(?:(?:під)?пункт|(?:під(?!розділ(?:ів|ам|ами|ах)$))?розділ|частин|статт|статей|абзац|глав|параграф|додат|книг|форм|груп|категорі|клас|рівн|позиці|граф|рядк|рядок|колонк|стовпц|таблиц|том)\p{L}{0,4}|ст|ч|п|пп|№)\.?$/iu;
// «пунктами 3 та» / «12 цього Порядку» — число названого елемента.
const ELEMENT_WORD = /(?<!\p{L})(?:(?:під)?пункт|статт|статей|абзац|частин|розділ|глав|додат)\p{L}{0,4}(?:\s+\d[\d\s,–-]*(?:,|\s(?:і|й|та|або|чи)))?$/iu;
const RELATED = /^(?:ц(?:ього|ієї|их)|Порядк|Положенн|Закон|Кодекс|Правил|Інструкц|(?:під)?пункт|статт|частин|розділ|глав|додат)/u;
const AWAITS = /(?:^|[^\p{L}])(?:ніж|(?<!\s(?:і|й|та|або|чи)\s)(?:менше|більше|менш|більш)|понад|протягом|упродовж|щонайменше|щонайбільше|не\s+(?:менш|більш)\s+як|становить|складає|дорівнює|(?:від|з)\s+\d+\s+до|кожні|перші|останні|плюс|мінус|коефіцієнт)$|\d\s*(?:[,–—-]|\s(?:і|й|та|або|чи))$|[=+/(]$/iu;
const PLACE_LEAD = /^(?:(?:під)?(?:пункт|розділ)ом|абзацом|статтею|частиною|главою)\s/iu; // «пунктом 2,» / «1 підпунктом 3», а не «пунктами 1,» / «2 розділу 3»
const ELEMENT_NUMBER = /(?<!\p{L})(?:(?:під)?(?:пункт|розділ)|частин|статт|статей|абзац|глав|додат)\p{L}{0,4}\s+\d/iu;
const ORDINAL = /^(?:перш|друг|трет|четверт|п.?ят|шост|сьом|восьм|дев.?ят|десят)\p{L}{1,4}(?!\p{L})/iu;
const NAME = "\\p{Lu}[\\p{L}'’ʼ-]+(?:\\s+\\p{Lu}[\\p{L}'’ʼ-]+|\\s+\\p{Lu}\\.)";
// «Підписав: Тестенко Тест …», «Сертифікат: 0A1B…», «Дійсний: з 01.01.2026 …» — мабуть, відмітка про підпис; «Підписав: посадова особа …» — норма.
const SIGN = new RegExp(`(?<!\\p{L})(?:(?:Підписа(?:в|ла|но)|Підписувач|Підписант)\\s*:?\\s*${NAME}|Сертифікат\\s*:?\\s*(?=[0-9A-F]*\\d)[0-9A-F]{8,}|Дійсний\\s*:?\\s*(?:з|до|по)\\s*\\d{2}\\.\\d{2}\\.\\d{4})`, 'u');

// Рядок поруч із впізнаною відміткою: «Підписав: начальник відділу …» чи саме ім'я.
const SIGNER_ROW = new RegExp(`^\\s*(?:(?:Підписа(?:в|ла|но)|Підписувач|Підписант)(?!\\p{L})|(?:${NAME}|\\p{Lu}\\.\\s*(?:\\p{Lu}\\.\\s*)?\\p{Lu}[\\p{L}'’ʼ-]+)(?:\\s+\\p{Lu}[\\p{L}'’ʼ-]+|\\s*\\p{Lu}\\.)?\\s*$)`, 'u');

// «обліку 1 2 вуликів» — кілька окремих цифр серед слів; рядок «1 2 3 4» цілком — номери граф таблиці.
const LOOSE = /(?<![\d.,№–—-])(?<=^|[\s\p{L},;)»”])\d(?:\s\d)+(?![\d.)]|,\d)/gu;
const SHORT = /(?<!\p{L})(?:грн|тис|млн|млрд|шт|кг|см|куб|кв|од|год|хв|р|рр)\.$/u; // «Плата, грн.» — шапка таблиці, а не кінець речення
const ORDER_ROW = /^\s*1(?:\s+\d{1,2}){2,}\s*$/u;
// Рядок із колонками: «Назва⇥кількість», «1⇥Вулики». Абзацний відступ і табуляція після номера чи тире («1)⇥веде реєстр;», «Стаття 5.⇥Облік») — не колонки.
const MARKER = /^[\s«„“"]*(?:(?:(?:Стаття|Розділ|Глава|Додаток|Примітка)\s+)?(?:\d[\d.¹²³⁴⁵⁶⁷⁸⁹⁰-]*|[IVXІХ]+)[.)]|\p{L}\)|[–—•*-])\s*/u;
const columns = (t) => /\S\s*\t\s*\S/u.test(t.replace(MARKER, ''));
// «1 журналу пасічника статтею 14 цього» — цифра на початку рядка посеред речення, яка нічого не лічить: відірвалася від номера (14¹).
const LEAD_DIGIT = /^\s*([1-9])\s+(?=\p{Ll})/u;

// Скільки знаків без пробілів буває на сторінці: менше — це рядки таблиці, а не сусідні сторінки, більше — між ними пропущено номер.
const PAGE_MIN = 800;
const PAGE_MAX = 6000;

const lineWord = (lines) => (lines.length === 1 || lines[0] === lines.at(-1) ? `рядок ${lines[0]}` : `рядки ${lines[0]}–${lines.at(-1)}`);

/**
 * Рядки проєкту, як їх бачить prepareText, → ознаки чужих рядків. rows: {text — що лишилося після штампа, raw — увесь рядок, blank, stamp, ff — одразу після чи
 * перед розривом сторінки, top — одразу після, line — номер рядка проєкту}.
 */
export function rowSigns(rows) {
  const at = []; // скільки знаків вище
  let seen = 0;
  for (const r of rows) {
    at.push(seen);
    seen += r.text.replace(/\s+/gu, '').length;
  }
  const near = (k, d) => {
    for (let j = k + d; j >= 0 && j < rows.length; j += d) if (!rows[j].blank) return j;
    return -1;
  };
  const apart = (k) => Boolean(rows[k - 1]?.blank || rows[k + 1]?.blank || rows[k].ff || rows[k - 1]?.stamp || rows[k + 1]?.stamp);
  /** Між рядком k і сусіднім рядком із текстом вище (після) чи нижче (перед) починається нова сторінка, хоч би між ними й порожні рядки. */
  const after = (k) => rows.slice(near(k, -1) + 1, k + 1).some((r) => r.top);
  const before = (k) => rows[k + 1] !== undefined && rows.slice(k + 1, near(k, 1) < 0 ? rows.length : near(k, 1) + 1).some((r) => r.top);
  const broken = (k) => Boolean(rows[k].top || rows[k - 1]?.blank || rows[k - 1]?.stamp);
  const nums = [];
  rows.forEach((r, k) => {
    const lone = r.text.match(NUM_ROW)?.[1];
    const glued = !lone && broken(k) ? r.text.match(GLUED)?.[1] : null;
    if (lone || glued) nums.push({ k, n: Number(lone || glued), apart: Boolean(glued) || apart(k) });
  });
  /** Скільки сусідніх номерів сторінок («11» вище, «13» нижче) стоять так само й на відстані сторінки. */
  const chain = (k, n, tight) => [-1, 1].filter((d) => nums.some((x) => (x.n - n) * d > 0 && (x.n - n) * d <= 2 && (x.k - k) * d > 0 && (tight || x.apart)
    && Math.abs(at[x.k] - at[k]) >= PAGE_MIN * Math.abs(x.n - n) && Math.abs(at[x.k] - at[k]) <= PAGE_MAX * Math.abs(x.n - n))).length;
  // Перша сторінка номера не має, тож «1» на відстані сторінки вище — лічба рядків таблиці, а не сторінок. І сторінка 7 не може стояти на початку тексту.
  const counted = (k, n) => at[k] < (n - 1) * PAGE_MIN || nums.some((x) => x.n === 1 && x.apart && x.k < k && at[k] - at[x.k] <= PAGE_MAX * (n - 1) && lone1(x.k));
  const lone1 = (k) => NUM_ROW.test(rows[k].text);
  const above = (k) => rows[near(k, -1)]?.text.trimEnd() || '';
  const torn = (k, next) => near(k, -1) >= 0 && !ENDED.test(above(k)) && /^\p{Ll}/u.test(next);
  const full = (k) => NUMERAL.test(above(k)) && !NAMED_NUMBER.test(above(k)); // «протягом 45» — число в реченні вже є
  /**
   * Чи потрібне число n самому реченню: 'own' — так («12 місяців», «пунктами 3 та» / «12 цього Порядку»); 'clash' — може бути («щонайменше» / «12 вуликів»);
   * 'weak' — може бути, але справжній номер сторінки переважає («Пасічник утримує» / «12 вуликів», «12 особа»); null — ні.
   */
  const tie = (k, n, next) => {
    const noun = next.match(COUNTED)?.[1];
    if (noun) return full(k) ? null : fits(n, noun) ? 'own' : 'weak';
    const up = above(k);
    if (ENDED.test(up)) return null;
    if (ELEMENT_WORD.test(up) && RELATED.test(next)) return 'own';
    if ((PLACE_WORD.test(up) || AWAITS.test(up)) && !ORDINAL.test(next)) return 'clash';
    return GENITIVE_MANY.test(next) || RELATED.test(next) || /^(?:до|і|й|та|або|чи)\s+\d/u.test(next) ? 'weak' : null;
  };
  /** Поруч, ближче за сторінку, ще одне таке число: «вулики» / «12» / «рамки» / «40». */
  const crowded = (k) => nums.some((x) => x.k !== k && x.apart && Math.abs(at[x.k] - at[k]) < PAGE_MIN);
  const cell = (k) => k >= 0 && /^\s*\d+(?:[.,]\d+)?\s*$/u.test(rows[k].text);
  const beside = (k) => [near(k, -1), near(k, 1)].some((j) => j >= 0 && columns(rows[j].text)); // поруч рядок з колонками
  /** Чи стоїть число серед інших: стовпчиком чи через один короткий рядок («Вулики» / «12» / «Рамки» / «40»). */
  const column = (k) => {
    const run = (step) => {
      let count = 1;
      for (const d of [-1, 1]) for (let j = k; ;) {
        const between = [];
        for (let s = 0; s < step; s++) {
          j = near(j, d);
          if (j < 0) break;
          if (s < step - 1) between.push(rows[j].text.trim());
        }
        if (!cell(j) || between.some((t) => t.length > 60 || ENDED.test(t) || /^\p{Ll}/u.test(t))) break;
        count++;
      }
      return count;
    };
    return run(1) >= 3 || run(2) >= 3;
  };
  /** Рядок з самого числа: 'page' — номер сторінки, 'own' — число самого тексту, 'unsure' — не видно; null — не такий рядок. */
  const lone = (k) => {
    if (PAGE_ROW.test(rows[k].text)) return 'page';
    const n = Number(rows[k].text.match(NUM_ROW)?.[1] ?? NaN);
    if (Number.isNaN(n)) return null;
    const next = rows[near(k, 1)]?.text.trim() || '';
    const gap = apart(k);
    const need = tie(k, n, next);
    const edge = rows[k].ff || after(k) || before(k) || rows[k - 1]?.stamp || rows[k + 1]?.stamp;
    const numbered = !counted(k, n) && chain(k, n, !gap) >= (gap ? 1 : 2);
    if (edge || numbered) return (need && need !== 'weak') || column(k) || (beside(k) && !(numbered && gap)) ? 'unsure' : 'page';
    if (column(k)) return 'own';
    if (beside(k)) return gap ? 'unsure' : 'own'; // таблицю могла розірвати сторінка: номер це чи клітинка, не видно
    if (gap && torn(k, next) && !need && n > 1 && !crowded(k)) return 'page'; // перша сторінка номера не має
    return !gap && need === 'own' ? 'own' : 'unsure';
  };
  /** «12 сайті держателя …» після розриву: довжина числа з пробілом — номер сторінки; 'unsure' — не видно; null — число самого тексту. */
  const glued = (k) => {
    if (!broken(k)) return null;
    const { text } = rows[k];
    const m = text.match(GLUED);
    // «пунктами 3 та» / «12 4 цього Порядку»: номер сторінки перед числом самого тексту чи саме число, не видно; «10 000 гривень» — одне число.
    if (!m) return /^\s*\d{1,3}\s+\d(?!\d\d(?!\d))/u.test(text) && !ORDER_ROW.test(text) && near(k, -1) >= 0 && !ENDED.test(above(k)) && !column(k) && !beside(k) ? 'unsure' : null;
    const rest = text.slice(m[0].length);
    const n = Number(m[1]);
    const numbered = !counted(k, n) && chain(k, n, false) > 0;
    const need = tie(k, n, rest);
    // «протягом» / «12 місяців» — число чекають з обох боків, тож розрив сторінки перед ним нічого не важить.
    const both = need === 'own' && [AWAITS, ELEMENT_WORD].some((r) => r.test(above(k)));
    if (need === 'own' || column(k) || beside(k)) return numbered || (after(k) && !both && !columns(rest)) ? 'unsure' : null;
    // Сам розрив сторінки чи обірване речення номером його не роблять: «утримує» / «12 пасік». Лише послідовні номери.
    return numbered && need !== 'clash' ? m[0].length : 'unsure';
  };
  /** Цифра на початку рядка посеред речення, яку PDF, мабуть, відірвав від якогось номера. */
  const lead = (k) => {
    const m = broken(k) ? null : rows[k].text.match(LEAD_DIGIT);
    const p = m ? near(k, -1) : -1;
    if (p < 0) return null;
    const rest = rows[k].text.slice(m[0].length);
    const up = above(k);
    const noun = rest.match(COUNTED)?.[1];
    if (noun) return full(k) || !fits(Number(m[1]), noun) ? m[1] : null;
    if (ENDED.test(up) || (AWAITS.test(up) && !PLACE_LEAD.test(rest))) return null;
    return PLACE_WORD.test(up) && !ORDINAL.test(rest) ? null : m[1]; // «частинами» / «3 другою та четвертою статті 8»
  };
  /** Рядок упритул до впізнаної відмітки про підпис, схожий на її частину: «Підписав: начальник відділу …», саме ім'я. */
  const signer = (k) => {
    const stamp = (j) => j >= 0 && rows[j].stamp && !rows[j].text.trim();
    if (!SIGNER_ROW.test(rows[k].text)) return false;
    return stamp(near(k, -1)) || stamp(near(k, 1)) || (/:\s*$/u.test(rows[k].text) && stamp(near(near(k, 1), 1))); // «Підписав:» / «начальник відділу …»
  };
  /** «1 2 3» окремим рядком — номери граф, якщо не стоїть посеред речення: «за статтями 14, 14, 14» / «1 2 3» / «цього Порядку» — маленькі цифри. */
  const graphs = (k) => ORDER_ROW.test(rows[k].text) && (beside(k) || (!ENDED.test(above(k).replace(SHORT, '')) && [-1, 1].every((d) => !ELEMENT_NUMBER.test(rows[near(k, d)]?.text || '')) && !torn(k, rows[near(k, 1)]?.text.trim() || '')));
  /** Число в кінці рядка перед розривом сторінки: «вносять на 12» / «сайті держателя». Номер це чи слово тексту, не видно, хіба що його чекає саме речення. */
  const foot = (k) => {
    const m = before(k) ? rows[k].text.match(/^(.*\p{L}.*?)\s(\d{1,3})\s*$/u) : null;
    if (!m || columns(rows[k].text) || [PLACE_WORD, AWAITS].some((r) => r.test(m[1].trimEnd()))) return false;
    const noun = (rows[near(k, 1)]?.text.trim() || '').match(COUNTED)?.[1];
    return !(noun && fits(Number(m[2]), noun));
  };
  return { near, lone, glued, lead, signer, graphs, foot };
}

/**
 * Чужі рядки між рядками from і to (з нуля, обидва включно) — від рядка з відкривною лапкою нового тексту до рядка із закривною.
 * start, end — де в цих рядках (місце у вихідному тексті) сам новий текст; nums — номери нових елементів: «2 4 . Витяг …» пункту 4² — його номер.
 * @returns {{page: number[], own: number[], strip: Map, skipped: string[], doubts: string[]}} page, own, strip — як читати ці рядки (prepareText);
 *   skipped — що пропущено; doubts — про що людина має подивитися сама
 */
export function foreignRows(rows, signs, from, to, start, end, nums = []) {
  const page = [];
  const own = [];
  const strip = new Map();
  const skipped = [];
  const doubts = [];
  const stamps = [];
  const shown = (k) => {
    const t = rows[k].raw.replace(/\s+/gu, ' ').trim();
    return `«${t.length > 60 ? `${t.slice(0, 59)}…` : t}» (рядок ${rows[k].line})`;
  };
  for (let k = from; k <= to; k++) {
    const r = rows[k];
    if (k < to && r.stamp) {
      stamps.push(r.line);
      if (r.rest) doubts.push(`у рядку з відміткою про електронний підпис ${shown(k)} є ще текст — чи належить він до нового тексту, не видно`);
      if (!r.text.trim()) continue;
    }
    if (r.blank) continue;
    const num = k > from && k < to ? signs.lone(k) : null;
    if (num === 'page') {
      page.push(k);
      skipped.push(`номер сторінки ${shown(k)}`);
      continue;
    }
    if (num === 'own') own.push(k);
    if (num === 'unsure') doubts.push(`окремий рядок ${shown(k)}: номер це сторінки, маленька цифра чи число самого тексту, не видно`);
    if (num) continue;
    const cut = k > from ? signs.glued(k) : null;
    if (cut === 'unsure') doubts.push(`число на початку рядка ${shown(k)}: номер це сторінки чи слово самого тексту, не видно`);
    else if (cut) {
      strip.set(k, cut);
      skipped.push(`номер сторінки «${r.text.trim().match(/^\d+/u)[0]}» (рядок ${r.line})`);
    }
    if (k < to && signs.foot(k)) doubts.push(`число в кінці рядка ${shown(k)}, після якого починається нова сторінка: номер це сторінки чи слово самого тексту, не видно`);
    const part = r.text.slice(k === from ? Math.max(0, start - r.s) : 0, k === to ? Math.max(0, end - r.s) : undefined);
    if (SIGN.test(part) || signs.signer(k)) doubts.push(`рядок ${shown(k)} схожий на відмітку про електронний підпис`);
    const loose = signs.graphs(k) || part.includes('\t') ? [] : [...part.matchAll(LOOSE)].filter((m) => {
      const [sup, base] = m[0].split(/\s/u);
      return !(/^[\s«„“"]*$/u.test(part.slice(0, m.index)) && /^\s+[.)]/u.test(part.slice(m.index + m[0].length)) && nums.includes(`${base}-${sup}`));
    }).map((m) => m[0]);
    const digit = k > from && !cut ? signs.lead(k) : null;
    for (const d of [...new Set([...loose, ...(digit ? [digit] : [])])]) doubts.push(`окремі цифри «${d}» у рядку ${shown(k)}: мабуть, це маленькі цифри номерів, які відірвалися під час перенесення з PDF, а чиї вони, не видно`);
  }
  if (stamps.length) skipped.push(`відмітку про електронний підпис (${lineWord(stamps)})`);
  return { page, own, strip, skipped, doubts };
}
