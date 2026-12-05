// 알레르기는 프롬프트에만 맡기지 않고, 결과를 서버에서 한 번 더 검사해요. (화면의 안내도 같은 해석을 써요)
// 단어 목록 기반의 보조 안전망이라 모든 경우를 잡지는 못해요.

const GROUPS = [
  { keys: ["우유", "유제품", "유당"], terms: ["우유", "치즈", "버터", "요거트", "요구르트", "생크림", "크림", "연유", "분유", "모짜렐라", "파마산"] },
  { keys: ["계란", "달걀", "난류", "알류", "메추리알"], terms: ["계란", "달걀", "메추리알", "마요네즈", "지단", "노른자", "흰자"] },
  { keys: ["땅콩", "피넛"], terms: ["땅콩", "피넛"] },
  { keys: ["견과", "견과류", "너트"], terms: ["견과", "아몬드", "호두", "캐슈", "피스타치오", "헤이즐넛", "마카다미아", "피칸", "잣", "잣가루", "땅콩"] },
  { keys: ["갑각", "갑각류"], terms: ["새우", "꽃게", "대게", "홍게", "게살", "게장", "게맛살", "크래미", "랍스터", "가재", "크릴", "게"] },
  { keys: ["새우"], terms: ["새우", "새우젓"] },
  { keys: ["게"], terms: ["게", "꽃게", "대게", "홍게", "게살", "게장", "게맛살", "크래미"] },
  { keys: ["조개", "조개류", "패류"], terms: ["조개", "바지락", "홍합", "전복", "가리비", "꼬막", "굴", "굴소스", "생굴"] },
  { keys: ["해산물"], terms: ["해산물", "새우", "꽃게", "게살", "게맛살", "크래미", "오징어", "문어", "낙지", "주꾸미", "조개", "바지락", "홍합", "전복", "굴소스", "생선", "고등어", "연어", "참치", "멸치", "어묵", "액젓", "게", "굴"] },
  { keys: ["생선", "어류"], terms: ["생선", "고등어", "연어", "참치", "멸치", "갈치", "명태", "동태", "대구살", "어묵", "액젓", "가쓰오", "가다랑어", "맛살"] },
  { keys: ["밀", "밀가루", "글루텐"], terms: ["밀", "밀가루", "빵", "파스타", "스파게티", "우동", "라면", "국수", "소면", "만두", "부침가루", "튀김가루", "또띠아", "간장", "어묵"] },
  { keys: ["대두", "콩"], terms: ["콩", "대두", "두부", "두유", "된장", "간장", "고추장", "쌈장", "청국장", "콩나물", "유부", "낫토"] },
  { keys: ["돼지고기", "돼지"], terms: ["돼지", "삼겹살", "목살", "베이컨", "햄", "소시지"] },
  { keys: ["소고기", "쇠고기"], terms: ["소고기", "쇠고기", "차돌", "우삼겹", "사골"] },
  { keys: ["닭고기", "닭"], terms: ["닭", "치킨"] },
  { keys: ["복숭아"], terms: ["복숭아"] },
  { keys: ["토마토"], terms: ["토마토", "케첩"] },
  { keys: ["메밀"], terms: ["메밀", "막국수"] },
];

// 단어 안에 알레르기 단어가 있어도 해당하지 않는 경우
const EXCEPTIONS = {
  버터: ["땅콩버터", "아몬드버터"],
  크림: ["코코넛크림"],
};

const KNOWN = new Set(GROUPS.flatMap((g) => [...g.keys, ...g.terms]));
const NONE = new Set(["없음", "없어", "없어요", "없다", "없습니다", "무", "x"]);
// 문장으로 적었을 때 식품 이름이 아닌 말
const NOISE = new Set(("못 안 잘 좀 다 것 거 등 및 그리고 또는 또 혹은 하고 이랑 랑 과 와 은 는 이 가 을 를 도 만 음 면 기 야 요 류 " +
  "종류 음식 식품 재료 제품 요리 가루 모두 전부 전체 절대 조금 약간 많이 심해 심함 정도 때문 같은 포함 들어간 들어가면 주의 조심 싫어 싫어함 불가 금지").split(" "));
const PREDICATE = /^먹(어|으|음|지|는|기|고|을)|(어요|아요|해요|돼요|워요|니다|세요|네요|데요|어서|아서)$/;
const MARKERS = /알레르기|알러지|못먹|안먹|있어|있음|있습|있고|빼고|빼주|빼줘|제외|안돼|안됨/g;
const PARTICLE = /(이랑|랑|하고|이나|이요|이에요|예요|에요|이야|요|와|과|은|는|이|가|을|를|도|만|나|에|의)$/;

const findGroup = (word) =>
  GROUPS.find((g) => g.keys.includes(word) || (word.endsWith("류") && g.keys.includes(word.slice(0, -1))));
const isKnown = (word) => KNOWN.has(word) || Boolean(findGroup(word));
const isNoise = (word) => NONE.has(word.toLowerCase()) || NOISE.has(word) || PREDICATE.test(word);

/** 띄어쓰기 없는 낱말 하나에서 걸러야 할 말들. 애매하면 넓게 담아요. */
function readWord(word) {
  if (isKnown(word)) return [word];
  if (word === "가루") return [word];
  const forms = [word];
  for (let rest = word.replace(PARTICLE, ""); rest !== forms.at(-1); rest = rest.replace(PARTICLE, "")) {
    if (isKnown(rest)) return [rest];
    // "오이", "사과"처럼 한 글자만 남으면 조사가 아니라고 봐요.
    if (rest.length < 2) break;
    forms.push(rest);
  }
  if (forms.some(isNoise)) return [];
  // "새우두부"처럼 붙여 쓴 경우: 안에 든 아는 식품도 함께 걸러요.
  const inside = [...KNOWN].filter((known) => known.length > 1 && word.includes(known))
    .sort((a, b) => word.indexOf(a) - word.indexOf(b));
  // "키위랑망고"처럼 이어 쓴 모르는 식품도 앞뒤를 각각 걸러요.
  const pieces = word.split(/이랑|랑|하고|와/).filter((piece) => piece.length > 1 && piece !== word);
  return [...inside, ...pieces.flatMap(readWord), ...forms];
}

/** 쉼표 없이 띄어 쓰거나, 점·조사·문장으로 적어도 나눠요. */
export function parseAllergies(input) {
  const words = [];
  const text = String(input ?? "").normalize("NFC").replace(/\p{Cf}/gu, "");
  // 문장 부호와 줄바꿈에서 먼저 끊어요. ("ㆍ"는 글자로 분류돼서 따로 넣어요)
  for (const chunk of text.split(/(?:[^\p{L}\p{M}\p{N}\s]|[ㆍ\r\n])+/u)) {
    const tokens = [];
    for (const token of chunk.split(/\s+/).filter(Boolean)) {
      // "돼지 고기", "밀 가루", "견과 류"는 한 단어예요.
      const joined = (tokens.at(-1) ?? "") + token;
      if (/^(고기|가루|류)/.test(token) && tokens.length && isKnown(joined.replace(PARTICLE, ""))) tokens[tokens.length - 1] = joined;
      else tokens.push(token);
    }
    const parts = tokens
      .flatMap((token) => (isKnown(token) ? [token] : token.replace(MARKERS, " ").split(" ")))
      // "가루"만 따로 적었으면 그대로 걸러요.
      .filter((part) => part && !/^\p{N}+$/u.test(part) && (isKnown(part) || !isNoise(part) || (part === "가루" && tokens.length === 1)));
    words.push(...parts.flatMap(readWord));
    // "참 깨"처럼 한 글자씩 띄어 쓴 모르는 말은 붙인 것도 걸러요.
    if (parts.length > 1 && !parts.some(isKnown) && parts.some((part) => part.length === 1)) words.push(parts.join(""));
  }
  return [...new Set(words)];
}

/** 알레르기 칸 아래에 보여줄 안내. 어떻게 읽었는지와, 목록에 없어 글자 그대로만 거르는 말을 알려요. */
export function allergyNotice(input) {
  const words = parseAllergies(input);
  if (!words.length) {
    const rest = String(input ?? "").replace(MARKERS, " ").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return rest.every((word) => NONE.has(word.toLowerCase())) ? "" : "알레르기를 읽지 못했어요. 쉼표로 나눠 식품 이름만 적어 주세요.";
  }
  const unknown = words.filter((word) => !isKnown(word));
  return [
    `검사하는 단어: ${words.join(", ")}`,
    unknown.length > 0 && `'${unknown.join("', '")}'은(는) 목록에 없는 말이라 같은 글자만 걸러요. 잘못 읽었다면 쉼표로 나눠 식품 이름만 적어 주세요.`,
  ].filter(Boolean).join(". ");
}

function contains(text, term, isName) {
  if (term.length === 1) {
    // 한 글자("게", "밀")는 재료/요리 이름에서 단어 전체가 일치할 때만.
    return isName && text.split(/[^가-힣A-Za-z]+/).includes(term);
  }
  let haystack = (isName ? text.replace(/\s+/g, "") : text).toLowerCase();
  for (const exception of EXCEPTIONS[term] ?? []) haystack = haystack.replaceAll(exception, "");
  return haystack.includes(isName ? term.replace(/\s+/g, "").toLowerCase() : term.toLowerCase());
}

function termsFor(allergy) {
  return [...new Set([allergy, ...(findGroup(allergy)?.terms ?? [])])];
}

/** 주어진 이름이 걸리는 알레르기 목록 */
export function matchAllergies(name, allergies) {
  return allergies.filter((allergy) => termsFor(allergy).some((term) => contains(name, term, true)));
}

/** 식단에서 발견된 알레르기 항목 목록 (중복 제거) */
export function findViolations(days, allergies) {
  const found = new Set();
  for (const allergy of allergies) {
    const terms = termsFor(allergy);
    for (const meal of days.flatMap((day) => day.meals)) {
      const names = [meal.name, ...meal.usedIngredients, ...meal.missingIngredients];
      const hit = terms.some(
        (term) => names.some((n) => contains(n, term, true)) || meal.steps.some((s) => contains(s, term, false)),
      );
      if (hit) found.add(allergy);
    }
  }
  return [...found];
}
