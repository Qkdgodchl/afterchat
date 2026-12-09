/**
 * 가명(참여자1…)과 실제 이름을 오가는 처리.
 *
 * 분석과 캐시에는 가명만 쓰고, 결과를 돌려줄 때만 실제 이름으로 되돌린다. 모델은 "참여자2가"처럼
 * 가명의 발음에 맞춰 조사를 붙이므로, 되돌릴 때 실제 이름의 받침에 맞게 조사를 고친다
 * ("참여자2가" → "태윤이", "참여자1은" → "지호는").
 */

/** 가명 뒤에 붙는 조사. 긴 것부터 맞춘다. 뒤에 글자가 더 이어지면(낱말의 일부) 건드리지 않는다. */
const ALIAS_WITH_JOSA = /참여자\d+(이랑|으로|이|가|은|는|을|를|과|와|랑|로)?(?![가-힣])/g;

/** 받침 있는 이름에 붙는 꼴 → 받침 없는 이름에 붙는 꼴 */
const JOSA_PAIRS: Array<[string, string]> = [
  ["이", "가"],
  ["은", "는"],
  ["을", "를"],
  ["과", "와"],
  ["이랑", "랑"],
  ["으로", "로"],
];

/** 마지막 글자의 받침: 없음 0, ㄹ 8, 그 밖은 0이 아닌 값. 한글이 아니면 null. */
function finalConsonant(name: string): number | null {
  const code = name.charCodeAt(name.length - 1) - 0xac00;
  if (code < 0 || code > 11171) return null;
  return code % 28;
}

/** 이름에 맞는 조사 꼴. 한글이 아닌 이름은 모델이 쓴 꼴을 그대로 둔다. */
export function josaFor(name: string, josa: string): string {
  const jong = finalConsonant(name);
  if (jong === null) return josa;
  const pair = JOSA_PAIRS.find(([withFinal, without]) => josa === withFinal || josa === without);
  if (!pair) return josa;
  const [withFinal, without] = pair;
  // "으로/로"는 ㄹ 받침 뒤에서도 "로"
  if (withFinal === "으로") return jong === 0 || jong === 8 ? without : withFinal;
  return jong === 0 ? without : withFinal;
}

/** 문자열 속 가명을 실제 이름으로 되돌리고 뒤의 조사를 맞춘다. */
export function restoreNamesInText(text: string, names: Map<string, string>): string {
  return text.replace(ALIAS_WITH_JOSA, (match: string, josa: string | undefined) => {
    const alias = josa ? match.slice(0, -josa.length) : match;
    const real = names.get(alias);
    if (!real) return match;
    return josa ? real + josaFor(real, josa) : real;
  });
}

/** 결과 객체 안의 모든 문자열에서 가명을 되돌린다. 이름 표는 이 요청 안에서만 쓰고 저장하지 않는다. */
export function restoreNames<T>(names: Map<string, string>, value: T): T {
  if (names.size === 0) return value;
  const walk = (v: unknown): unknown =>
    typeof v === "string"
      ? restoreNamesInText(v, names)
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === "object" && !(v instanceof Date)
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  return walk(value) as T;
}

/** 질문에 나온 실제 이름을 가명으로 바꾼다. 세 글자 한글 이름은 성을 뗀 이름("서진")으로도 찾는다. */
export function toAliases(question: string, names: Map<string, string>): string {
  const pairs: Array<[string, string]> = [];
  for (const [alias, real] of names) {
    if (real.length >= 2) pairs.push([real, alias]);
    if (/^[가-힣]{3}$/.test(real)) pairs.push([real.slice(1), alias]);
  }
  pairs.sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
  let out = question;
  for (const [name, alias] of pairs) out = out.split(name).join(alias);
  return out;
}
