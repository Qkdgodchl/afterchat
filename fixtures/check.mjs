// fixtures 포맷·id 검사: node fixtures/check.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'demo');
const errors = [];
const fail = (m) => errors.push(m);

const ROLES = new Set(['USER', 'ASSISTANT', 'MEMBER']);
const TYPES = new Set(['CONTINUES', 'SUPERSEDES', 'CONTRADICTS', 'RESOLVES', 'REFINES', 'SAME_PROJECT']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([+-]\d{2}:\d{2}|Z)$/;

const convs = new Map();
for (const f of fs.readdirSync(path.join(dir, 'conversations')).filter((f) => f.endsWith('.json'))) {
  const c = JSON.parse(fs.readFileSync(path.join(dir, 'conversations', f), 'utf8'));
  const where = `conversations/${f}`;
  if (c.id + '.json' !== f) fail(`${where}: id와 파일 이름이 다름`);
  if (c.source !== 'DEMO') fail(`${where}: source는 DEMO`);
  if (!c.title) fail(`${where}: title 없음`);
  if (!ISO.test(c.startedAt ?? '')) fail(`${where}: startedAt 형식`);
  if (!Array.isArray(c.messages) || c.messages.length < 6 || c.messages.length > 16)
    fail(`${where}: 메시지 수 ${c.messages?.length} (6~16)`);
  c.messages?.forEach((m, i) => {
    if (!ROLES.has(m.role)) fail(`${where}#${i}: role ${m.role}`);
    if (m.role === 'MEMBER' && !m.authorAlias) fail(`${where}#${i}: MEMBER에 authorAlias 없음`);
    if (!m.content) fail(`${where}#${i}: content 없음`);
    if (m.sentAt && !ISO.test(m.sentAt)) fail(`${where}#${i}: sentAt 형식`);
  });
  convs.set(c.id, c);
}

const exp = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
const has = (id, where) => convs.has(id) || fail(`expected.${where}: 없는 대화 id ${id}`);
const time = (id) => Date.parse(convs.get(id)?.startedAt);

for (const [i, r] of exp.relations.entries()) {
  const w = `relations[${i}]`;
  if (!TYPES.has(r.type)) fail(`${w}: type ${r.type}`);
  has(r.from, w); has(r.to, w);
  if (time(r.from) >= time(r.to)) fail(`${w}: from(${r.from})이 to(${r.to})보다 이르지 않음`);
  if (!r.note) fail(`${w}: note 없음`);
  if (['SUPERSEDES', 'CONTRADICTS', 'RESOLVES', 'REFINES'].includes(r.type) && !(r.fromClaim && r.toClaim))
    fail(`${w}: 주장 단위 관계에 fromClaim/toClaim 없음`);
}
const flowOf = new Map();
exp.flows.forEach((f, i) => f.conversations.forEach((id) => {
  has(id, `flows[${i}]`);
  if (flowOf.has(id)) fail(`flows: ${id}가 두 흐름에 속함`);
  flowOf.set(id, i);
}));
exp.unrelated.forEach((id) => { has(id, 'unrelated'); if (flowOf.has(id)) fail(`unrelated ${id}가 흐름에 속함`); });
for (const r of exp.relations) {
  if (flowOf.get(r.from) !== flowOf.get(r.to)) fail(`relation ${r.from}→${r.to}: 서로 다른 흐름`);
}
exp.openQuestions.forEach((q, i) => q.askedIn.forEach((id) => has(id, `openQuestions[${i}]`)));
exp.resolvedQuestions.forEach((q, i) => {
  has(q.askedIn, `resolvedQuestions[${i}]`); has(q.resolvedIn, `resolvedQuestions[${i}]`);
  if (!exp.relations.some((r) => r.type === 'RESOLVES' && r.from === q.askedIn && r.to === q.resolvedIn))
    fail(`resolvedQuestions[${i}]: 짝이 되는 RESOLVES 관계 없음`);
});
exp.decisions.forEach((d, i) => d.history.forEach((h) => has(h.conversation, `decisions[${i}]`)));
(exp.hardNegatives ?? []).forEach((n, i) => { has(n.a, `hardNegatives[${i}]`); has(n.b, `hardNegatives[${i}]`); });

const unassigned = [...convs.keys()].filter((id) => !flowOf.has(id) && !exp.unrelated.includes(id));
if (unassigned.length) fail(`흐름에도 unrelated에도 없는 대화: ${unassigned.join(', ')}`);

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
const count = (t) => exp.relations.filter((r) => r.type === t).length;
console.log(`OK: 대화 ${convs.size}개, 관계 ${exp.relations.length}개 (` +
  [...TYPES].map((t) => `${t} ${count(t)}`).join(', ') + `), 흐름 ${exp.flows.length}개, 무관 ${exp.unrelated.length}개`);
