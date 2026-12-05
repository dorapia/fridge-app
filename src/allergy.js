// 알레르기는 프롬프트에만 맡기지 않고, 결과를 서버에서 한 번 더 검사해요.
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

const NONE = new Set(["없음", "없어", "없어요", "없다", "무", "x", "-"]);
const strip = (word) => word.trim().replace(/\s*(알레르기|알러지)\s*$/, "").trim();
const findGroup = (word) =>
  GROUPS.find((g) => g.keys.includes(word) || (word.endsWith("류") && g.keys.includes(word.slice(0, -1))));

export function parseAllergies(input) {
  const words = [];
  for (const chunk of String(input ?? "").split(/[,，、/;·\n]+/)) {
    const word = strip(chunk);
    if (!word || NONE.has(word.toLowerCase())) continue;
    // "땅콩 새우" 처럼 띄어 쓴 경우: 모두 아는 알레르기면 나눠요.
    const parts = word.split(/\s+/).map(strip).filter(Boolean);
    if (parts.length > 1 && parts.every(findGroup)) words.push(...parts);
    else words.push(word);
  }
  return [...new Set(words)];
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
