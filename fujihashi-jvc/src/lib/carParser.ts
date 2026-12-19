import { guessYmd, normalizeText, today } from './util';

export type PersonKind = 'child' | 'adult' | 'sibling';
/** 名簿照合用（家庭の子ども1人ずつ） */
export interface RosterPerson { id: string; name: string; kana?: string; guardian: string; householdId: string }

export interface ParsedRider { name: string; kind: PersonKind; relation?: string }
export interface ParsedCar { name: string; driver: string; riders: ParsedRider[]; driverInferred?: boolean }
export interface CarSplitResult { date?: string; title?: string; destination?: string; cars: ParsedCar[] }

const ADULT_REL = ['お父さん', 'お母さん', 'おじいちゃん', 'おばあちゃん', '祖父', '祖母', 'じいじ', 'ばあば', 'パパ', 'ママ', '叔父', '叔母', '父', '母'];
const SIB_REL = ['お兄ちゃん', 'お姉ちゃん', '兄', '姉', '弟', '妹'];
const REL_RE = new RegExp(`(${[...ADULT_REL, ...SIB_REL].join('|')})$`);
const HONORIFIC_RE = /(さん|ちゃん|くん|君|様)$/;
const BULLET_RE = /^[\s・\-－ー*＊•●○◯◎■□◆◇▶▷→⇒☆★🚗🚙🚘✅️\d①-⑳]+[\.\)．、]?\s*/u;

export function classify(raw: string): ParsedRider {
  let name = raw.trim().replace(HONORIFIC_RE, '').trim();
  // 「鈴木母(父)」のような書き添えは判定から外す（名前には残す）
  const note = name.match(/\s*[(（][^()（）]*[)）]$/)?.[0] ?? '';
  const m = name.slice(0, name.length - note.length).replace(HONORIFIC_RE, '').match(REL_RE);
  if (m) {
    const relation = m[1].replace(/^お/, '').replace(/(さん|ちゃん)$/, '');
    const rel = relation === '父さん' ? '父' : relation === '母さん' ? '母' : relation;
    const kind: PersonKind = SIB_REL.includes(m[1]) ? 'sibling' : 'adult';
    name = name.replace(/\s+/g, '');
    return { name, kind, relation: rel };
  }
  return { name, kind: 'child' };
}

function isCarHeader(line: string): RegExpMatchArray | null {
  const flat = line.replace(/[\s\u3000]+/g, '');
  if (/車割|配車|乗車|駐車|洗車|車で|車出し(?!:)/.test(flat)) return null;
  if (/^[※＊*]/.test(line.trim())) return null; // 注意書き（例: ※平島車&鈴木車は…）
  return line.match(/^[\s【\[《<〈「『]*(?:[①-⑳]|\d+[\.\)．]|[🚗🚙🚘■◆●▶]+)?\s*([^\s【】\[\]《》:()、,]{1,12}?)\s*(号車|車)\s*(?:[】\]》>〉」』])?/u);
}

function extractDriver(text: string): string | undefined {
  const m =
    text.match(/(?:運転手?|ドライバー|driver)\s*[:は＝=]?\s*([^\s,、)\]】]+)/i) ??
    text.match(/[(（【\[]\s*([^()（）\s]+?)\s*(?:運転|が運転)\s*[)）】\]]/);
  return m ? classify(m[1]).name : undefined;
}

function splitNames(line: string): string[] {
  const body = line.replace(/^(子ども|子供|こども|子|大人|保護者|同乗|乗車)\s*[:：]\s*/, '');
  const parts = body.split(/[、,，/／・\t]+/).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    const tokens = p.split(/\s+/).filter(Boolean);
    if (tokens.length === 2 && !tokens.some((t) => REL_RE.test(t.replace(HONORIFIC_RE, '')))) {
      out.push(tokens.join(' ')); // 「三浦 ゆい」は姓名として扱う
    } else out.push(...tokens);
  }
  return out
    .map((s) => s.replace(/[(（]\s*\d+\s*[名人]?\s*[)）]/g, '').replace(/[。!！]+$/, '').trim())
    .filter((s) => s && !/^(計|合計)?\d+\s*[名人]$/.test(s) && !/^\d+$/.test(s) && !/^[A-Z]$/.test(s) && !/^(以上|よろしく|お願いします)/.test(s));
}

/** 車名の横の書き添えが、名前ではなく場所の指示か（区切りがなく1語で、場所らしい言葉か「〇〇P」） */
function isPlaceNote(rest: string): boolean {
  const t = rest.trim();
  if (!t || /[、,，/／・]/.test(t) || /\s/.test(t) || REL_RE.test(t.replace(HONORIFIC_RE, ''))) return false;
  return /(学校|校内|校庭|校門|駐車|パーキング|近隣|現地|集合|直行|会場|体育館|グラウンド|公園|駅|内|前|横|裏|付近)/.test(t) || /[PＰ]$/.test(t);
}

/** LINE の車割り文章を解析（ルールベース。AI解析が使えない場合も動作） */
export function parseCarSplit(input: string, base = today()): CarSplitResult {
  const text = normalizeText(input);
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    // 写真の文字認識で付く表計算ソフトの行番号（例:「33 畑 車 …」）や列の記号（A B C …）を外す
    .map((l) => (/^\d{1,2}\s*[\/月]\s*\d/.test(l) ? l : l.replace(/^\d{1,3}\s+(?=\D)/, '')))
    .filter((l) => l && !/^\d+$/.test(l) && !/^([A-Z]\s*){2,}$/.test(l));
  const res: CarSplitResult = { cars: [] };
  let cur: ParsedCar | null = null;
  // 表の形（1行1台: 車名｜運転手｜同乗者…）。Excel・Numbers・スプレッドシートからのコピー
  let tableMode = false;
  let stopped = false;
  for (const line of lines) {
    if (stopped) break;
    if (/^[※＊*]/.test(line)) continue; // 注意書きは読まない
    if (/^【?(チーム)?持ち物|^【持/.test(line.replace(/\s/g, ''))) {
      stopped = true; // 持ち物などの欄から下は配車ではない
      continue;
    }
    if (/^配\s*車(\s|$)/.test(line)) continue; // 表の見出し（配車｜1｜2｜3…）
    const venue = line.match(/^会\s*場[\s:：]+(.+)$/);
    if (venue && !cur) {
      res.destination = venue[1].replace(/[【\[].*$/, '').trim();
      continue;
    }
    if (!res.date) {
      const dm = line.match(/(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*日?/);
      if (dm && !isCarHeader(line)) {
        res.date = guessYmd(Number(dm[1]), Number(dm[2]), base);
        const rest = line.replace(dm[0], '').replace(/\([日月火水木金土祝・]+\)/g, '').replace(/車割り?|配車|のお知らせ|について/g, '').replace(/[【】\[\]]/g, ' ').trim();
        if (rest && !res.title) res.title = rest.split(/\s+/).find((x) => x.length > 1);
        continue;
      }
    }
    const place = line.match(/(?:場所|会場|行き先|目的地)\s*[:は]\s*(.+)$/) ?? line.match(/@\s*(.+)$/);
    if (place && !cur) {
      res.destination = place[1].trim();
      continue;
    }
    const h = isCarHeader(line);
    if (h) {
      if (line.includes('\t') || line.split(/\s+/).length >= 4) tableMode = true;
      const name = `${h[1].replace(BULLET_RE, '')}${h[2] === '号車' ? '号車' : '車'}`;
      cur = { name, driver: '', riders: [] };
      res.cars.push(cur);
      const rest = line.slice(h[0].length);
      const drv = extractDriver(line);
      if (drv) cur.driver = drv;
      const restNames = rest.replace(/[(（【\[][^)）】\]]*[)）】\]]/g, '').replace(/(運転手?|ドライバー)\s*[:は]?\s*\S+/, '').replace(/^\s*[:：]\s*/, '');
      // 車名の横の1語（例:【〇〇車】学校内／近隣P）は駐車場所などの書き添え。人の名前として読まない
      if (!isPlaceNote(restNames)) for (const n of splitNames(restNames)) cur.riders.push(classify(n));
      continue;
    }
    if (!cur) {
      if (!res.title && /遠征|大会|試合|練習/.test(line)) res.title = line.replace(/[【】\[\]]/g, '').trim();
      continue;
    }
    if (tableMode) continue; // 表の形では、車の行以外は読まない
    const isDriverLine = /^(運転手?|ドライバー)/.test(line.replace(BULLET_RE, '')) || /^[(（【\[][^)）】\]]*運転\s*[)）】\]]$/.test(line);
    const drv = isDriverLine ? extractDriver(line) : undefined;
    if (drv) {
      cur.driver = drv;
      continue;
    }
    const clean = line.replace(BULLET_RE, '');
    for (const n of splitNames(clean)) cur.riders.push(classify(n));
  }
  // 写真の文字認識で表が「列ごと」に並んだ場合（車名がまとめて先に出て、名前があとに続く）:
  // 最後の車に全員が入っていて、人数が車の台数で割り切れるときは、列の順に各車へ配り直す
  const n = res.cars.length;
  const last = res.cars[n - 1];
  if (n >= 2 && res.cars.slice(0, -1).every((c) => !c.riders.length && !c.driver) && last && !last.driver && last.riders.length >= n * 2 && last.riders.length % n === 0) {
    const all = last.riders;
    last.riders = [];
    all.forEach((r, i) => res.cars[i % n].riders.push(r));
  }
  for (const c of res.cars) {
    // 「母」「父」だけの書き方は、同じ車の家族の名字を付ける（例: 鈴木父、母 → 鈴木母）
    const fam = c.riders.find((r) => r.relation && r.name.length > r.relation.length && r.name.endsWith(r.relation));
    const sur = fam ? fam.name.slice(0, fam.name.length - fam.relation!.length) : '';
    if (sur) for (const r of c.riders) if (r.relation && r.name === r.relation) r.name = `${sur}${r.relation}`;
    // 運転手の書き方がなければ、先頭に書いてある人を運転手とする（例:【三浦車】三浦母、…）
    if (!c.driver && c.riders.length) {
      c.driver = c.riders[0].name;
      c.driverInferred = true;
    }
    if (!c.driver) continue;
    // 運転手が乗車リストにもいれば重複させない
    c.riders = c.riders.filter((r) => r.name !== c.driver);
  }
  return res;
}

// ---- 名簿との照合 ----

const surname = (m: RosterPerson) => m.name.split(/\s+/)[0];
const given = (m: RosterPerson) => m.name.split(/\s+/).slice(1).join('') || m.name;
export const compact = (s: string) => s.replace(/\s+/g, '');

export function matchPeople(name: string, kind: PersonKind, people: RosterPerson[]): RosterPerson[] {
  const n = compact(name).replace(/[(（][^()（）]*[)）]$/, '');
  if (kind === 'child' || kind === 'sibling') {
    const direct = people.filter((m) => compact(m.name) === n || given(m) === n || (m.kana && compact(m.kana) === n));
    if (direct.length || kind === 'child') return direct;
  }
  // 「三浦母」「三浦兄」→ 姓で家庭を特定
  const sn = n.replace(REL_RE, '');
  if (!sn) return [];
  return people.filter((m) => surname(m) === sn || compact(m.guardian).startsWith(sn));
}
