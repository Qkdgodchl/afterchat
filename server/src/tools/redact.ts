/**
 * 붙여 넣은 대화에서 전화번호와 계좌·카드번호처럼 보이는 숫자를 분석 전에 가린다.
 * 이름은 names.ts가 가명으로 바꾸고, 숫자는 여기서 아예 지운다 (되돌리지 않는다).
 */

/** 휴대폰·지역번호 (010-1234-5678, 01012345678, +82 10 1234 5678, 02-123-4567) */
const PHONE = /(?<![\d-])(?:\+82[-\s.]?|0)(?:1[016789]|2|[3-6][1-5])[-\s.]?\d{3,4}[-\s.]?\d{4}(?![\d-])/g;

/** 숫자 10~16개가 하이픈으로 이어진 덩어리 (계좌번호, 카드번호). 공백은 날짜·시각과 섞이므로 잇지 않는다 */
const LONG_NUMBER = /(?<![\d-])\d(?:\d|-(?=\d)){9,22}(?![\d-])/g;

/** 공백으로 띄운 카드번호 (1234 5678 9012 3456) */
const SPACED_CARD = /(?<!\d)\d{4} \d{4} \d{4} \d{4}(?!\d)/g;

export const PHONE_MASK = "[전화번호]";
export const ACCOUNT_MASK = "[계좌번호]";

export function redactNumbers(text: string): string {
  return text.replace(PHONE, PHONE_MASK).replace(SPACED_CARD, ACCOUNT_MASK).replace(LONG_NUMBER, (m) => {
    const digits = m.replace(/\D/g, "").length;
    return digits >= 10 && digits <= 16 ? ACCOUNT_MASK : m;
  });
}
