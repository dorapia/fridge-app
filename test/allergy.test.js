// 알레르기를 쉼표 없이 적어도 서버의 2차 검사가 빠지지 않아야 해요.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { allergyNotice, findViolations, matchAllergies, parseAllergies } from "../public/allergy.js";
import { createPlan } from "../src/claude.js";

const meal = (name) => ({ name, usedIngredients: [name], missingIngredients: [], steps: ["볶아요."] });
const violates = (input, name) => findViolations([{ meals: [meal(name)] }], parseAllergies(input)).length > 0;

describe("쉼표 없는 알레르기 입력", () => {
  const cases = {
    "새우 두부": ["새우", "두부"],
    "새우.두부": ["새우", "두부"],
    "새우랑 땅콩": ["새우", "땅콩"],
    "새우와 땅콩": ["새우", "땅콩"],
    "땅콩 키위": ["땅콩", "키위"],
    "새우 못 먹어요": ["새우"],
  };
  for (const [input, expected] of Object.entries(cases)) {
    test(input, () => {
      assert.deepEqual(parseAllergies(input), expected);
      for (const food of expected) {
        assert.equal(violates(input, `${food} 볶음`), true, food);
        assert.equal(matchAllergies(food, parseAllergies(input)).length, 1, food);
      }
    });
  }

  test("붙여 쓰거나 조사·말끝이 붙어도 걸러요", () => {
    for (const [input, foods] of [
      ["새우랑땅콩", ["새우", "땅콩"]],
      ["새우두부", ["새우", "두부"]],
      ["새우,두부랑 키위도 안 돼요", ["새우", "두부", "키위"]],
      ["키위알레르기 있어요", ["키위"]],
      ["키위있어요", ["키위"]],
      ["게랑 밀은 못먹어요", ["게", "밀"]],
      ["1) 새우 2) 복숭아", ["새우", "복숭아"]],
      ["새우랑키위", ["새우", "키위"]],
      ["키위랑망고", ["키위", "망고"]],
      ["키위와망고", ["키위", "망고"]],
      ["새우, 가루", ["고춧가루"]],
      ["참 깨", ["참깨"]],
      ["돼지 고기", ["삼겹살"]],
      ["새우".normalize("NFD"), ["새우"]],
    ]) {
      for (const food of foods) assert.equal(violates(input, food), true, `${input} → ${food}`);
    }
  });

  test("원래 단어는 쪼개지 않고, 없다는 말은 알레르기가 아니에요", () => {
    for (const word of ["오이", "사과", "포도", "콩나물", "땅콩", "갑각류", "메추리알"]) assert.deepEqual(parseAllergies(word), [word]);
    assert.deepEqual(parseAllergies("돼지 고기"), ["돼지고기"]);
    for (const input of ["", "없음", "없어요", "알레르기 없어요", "x", "-"]) assert.deepEqual(parseAllergies(input), [], input);
  });

  test("말끝의 낱말은 평범한 조리 단계를 걸지 않아요", () => {
    const days = [{ meals: [{ ...meal("계란찜"), steps: ["조금만 넣어요.", "절대 태우지 말고 주의해요.", "먹으면 맛있어요."] }] }];
    assert.deepEqual(findViolations(days, parseAllergies("새우는 조금만 먹으면 절대 안 돼요 주의")), []);
  });

  test("서버는 쉼표 없이 적은 알레르기가 든 식단을 보여주지 않아요", async () => {
    const client = {
      beta: { messages: { stream: () => ({ finalMessage: async () => ({
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify({
          days: [{ date: "2026-12-05", meals: [{ ...meal("새우 볶음"), cookMinutes: 10, kcal: 300 }] }], notes: "",
        }) }],
      }) }) } },
    };
    for (const allergies of Object.keys(cases).filter((input) => input.includes("새우"))) {
      await assert.rejects(createPlan(client, {
        startDate: "2026-12-05",
        ingredients: [{ name: "새우", quantity: "", expiry: "" }],
        conditions: { allergies, dislikes: "", notes: "", maxMinutes: null, days: 1, mealsPerDay: 1 },
      }), /알레르기 식품\(새우\)/, allergies);
    }
  });

  test("어떻게 읽었는지, 목록에 없는 단어가 있는지 알려요", () => {
    assert.equal(allergyNotice(""), "");
    assert.equal(allergyNotice("없음"), "");
    assert.equal(allergyNotice("새우랑 땅콩"), "검사하는 단어: 새우, 땅콩");
    assert.match(allergyNotice("땅콩 키위"), /검사하는 단어: 땅콩, 키위\. '키위'.*같은 글자만/);
    assert.match(allergyNotice("못 먹어요"), /읽지 못했어요/);
  });
});
