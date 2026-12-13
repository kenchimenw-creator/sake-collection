// imports/ の登録データを検証する（Claude Code が作成後に実行する）
//   node tools/check-imports.mjs
// index.html の TAXONOMY（種別／大分類／小分類）・STATUSES・DEFAULT_COUNTRIES を読み取り、
// imports/index.json と各ファイルの形式・値をチェックする。エラーがあれば終了コード 1
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const readConst = (name, multiline = false) => {
  const re = multiline ? new RegExp(`const ${name} = (\\[[\\s\\S]*?\\n\\]);`) : new RegExp(`const ${name} = (\\[[^\\]]*\\]);`);
  const m = re.exec(html);
  if (!m) throw new Error(`index.html に ${name} が見つかりません`);
  return Function(`return ${m[1]};`)();
};
const TAXONOMY = readConst('TAXONOMY', true);
const CATEGORIES = TAXONOMY.map((c) => c.name);
const groupsOf = (cat) => (TAXONOMY.find((c) => c.name === cat)?.groups || []).map(([g]) => g);
const STATUSES = readConst('STATUSES');
const COUNTRIES = readConst('DEFAULT_COUNTRIES');

const errors = [];
const warns = [];
const dir = path.join(root, 'imports');
const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
if (!Array.isArray(index.files)) errors.push('index.json: files が配列ではありません');
const files = index.files || [];
if (new Set(files).size !== files.length) errors.push('index.json: 同じファイル名が重複しています');

const NAME_RE = /^\d{8}-\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.json$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const PHOTO_RE = /^photos\/[A-Za-z0-9][A-Za-z0-9._-]*\.(jpe?g|png|webp)$/i;
const MAX_PHOTOS = 3;
const usedPhotos = new Set();
const isNum = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));

for (const name of files) {
  const e = (msg) => errors.push(`${name}: ${msg}`);
  if (!NAME_RE.test(name)) e('ファイル名は YYYYMMDD-HHMM-<英小文字・数字・ハイフンのスラッグ>.json にしてください');
  const p = path.join(dir, name);
  if (!fs.existsSync(p)) { e('ファイルがありません'); continue; }
  let data;
  try { data = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (err) { e(`JSON として読めません（${err.message}）`); continue; }
  if (data.app !== 'sake-collection') e('app は "sake-collection" にしてください');
  if (![1, 2].includes(data.version)) e('version は 2（旧形式は 1）にしてください');
  const newOnes = data.bottles === undefined ? [] : data.bottles;
  const reps = data.repurchases === undefined ? [] : data.repurchases;
  if (!Array.isArray(newOnes) || !Array.isArray(reps)) { e('bottles／repurchases は配列にしてください'); continue; }
  if (!newOnes.length && !reps.length) { e('bottles（新規）も repurchases（再購入）も空です'); continue; }
  const entries = [...newOnes.map((b, i) => ['bottles', i, b]), ...reps.map((b, i) => ['repurchases', i, b])];
  entries.forEach(([key, i, b]) => {
    const be = (msg) => e(`${key}[${i}] ${msg}`);
    const bw = (msg) => warns.push(`${name}: ${key}[${i}] ${msg}`);
    if (!b || typeof b !== 'object') { be('オブジェクトにしてください'); return; }
    if ('no' in b) be('no は付けないでください');
    if (key === 'bottles' && b.repurchase !== undefined) { be('再購入は bottles ではなく repurchases に書いてください（古い版のアプリが新規として取り込むのを防ぐため）'); return; }
    if (key === 'repurchases' && b.repurchase === undefined) { be('repurchases の各項目には repurchase: { "no", "name" } が必要です'); return; }
    // 再購入：既存の記録（No.）に購入履歴を追加する。分類などは書かない
    if (b.repurchase !== undefined) {
      const r = b.repurchase;
      if (!r || typeof r !== 'object') { be('repurchase は { "no": 番号, "name": "銘柄名" } にしてください'); return; }
      if (!(Number.isInteger(r.no) && r.no > 0)) be('repurchase.no はアプリの No.（1以上の整数）にしてください');
      if (!r.name || typeof r.name !== 'string') be('repurchase.name に対象の銘柄名を書いてください（確認画面での照合用）');
      if (!YMD_RE.test(b.purchaseDate || '')) be('再購入の purchaseDate（YYYY-MM-DD）は必須です');
      if (!STATUSES.includes(b.status)) be(`status「${b.status}」は ${STATUSES.join('／')} のいずれかにしてください`);
      for (const k of ['volumeMl', 'priceTHB']) if (b[k] !== undefined && !isNum(b[k])) be(`${k} は数値（または null）にしてください`);
      if (b.shop !== undefined && typeof b.shop !== 'string') be('shop は文字列にしてください');
      if (b.photos !== undefined && !(Array.isArray(b.photos) && !b.photos.length)) be('再購入では photos を使えません（写真はアプリで追加）');
      const extra = Object.keys(b).filter((k) => !['repurchase', 'purchaseDate', 'priceTHB', 'volumeMl', 'shop', 'status', 'photos'].includes(k));
      if (extra.length) bw(`再購入では ${extra.join('・')} は使われません（既存の記録の内容が残ります）`);
      return;
    }
    // 写真：ユーザーから受け取ったものだけ imports/photos/ に置いてパスで指定（なければ空配列）
    if (!Array.isArray(b.photos)) be('photos は配列にしてください（写真がなければ []）');
    else {
      if (b.photos.length > MAX_PHOTOS) be(`photos は${MAX_PHOTOS}枚までです`);
      b.photos.forEach((src) => {
        if (typeof src !== 'string' || !PHOTO_RE.test(src)) { be(`photos「${src}」は "photos/<ファイル名>.jpg" の形式にしてください`); return; }
        if (!fs.existsSync(path.join(dir, src))) be(`photos「${src}」のファイルがありません`);
        usedPhotos.add(src);
      });
    }
    if (!b.name || typeof b.name !== 'string') be('name がありません');
    // 購入日が不明なら省略可（アプリの取り込み日で登録される）
    if (b.purchaseDate !== undefined && !YMD_RE.test(b.purchaseDate)) be('purchaseDate は YYYY-MM-DD にしてください（不明なら項目ごと省略）');
    if (b.category === 'バーボン') {
      bw('category「バーボン」は旧形式です（アプリが「ウイスキー／バーボン」に変換します）。category: "ウイスキー", group: "バーボン" で書いてください');
    } else if (!CATEGORIES.includes(b.category)) {
      be(`category「${b.category}」は ${CATEGORIES.join('／')} のいずれかにしてください`);
    }
    // 大分類：種別ごとの一覧の値のみ（空欄・省略は可）
    if (b.group !== undefined && b.group !== '') {
      const cat = b.category === 'バーボン' ? 'ウイスキー' : b.category;
      if (!groupsOf(cat).includes(b.group)) be(`group「${b.group}」は「${cat}」の大分類（${groupsOf(cat).join('／')}）のいずれかにしてください`);
    }
    if (b.style !== undefined && typeof b.style !== 'string') be('style は文字列にしてください');
    if (b.subCategory !== undefined) {
      if (b.group !== undefined || b.style !== undefined) be('subCategory（旧形式）と group／style を同時に使わないでください');
      else bw('subCategory は旧形式です（アプリが自動で大分類・小分類に変換します）。group・style で書いてください');
    }
    if (!STATUSES.includes(b.status)) be(`status「${b.status}」は ${STATUSES.join('／')} のいずれかにしてください`);
    if (b.country && !COUNTRIES.includes(b.country)) bw(`country「${b.country}」は DEFAULT_COUNTRIES にない表記です（意図どおりか確認）`);
    // 空欄の項目は省略してよい（アプリ側で空欄として扱う）。値がある場合は型をチェック
    for (const k of ['volumeMl', 'abv', 'priceTHB']) if (b[k] !== undefined && !isNum(b[k])) be(`${k} は数値（または null）にしてください`);
    if (!(Number.isInteger(b.rating) && b.rating >= 0 && b.rating <= 5)) be('rating は 0〜5 の整数にしてください');
    for (const k of ['brand', 'country', 'region', 'shop', 'memo']) if (b[k] !== undefined && typeof b[k] !== 'string') be(`${k} は文字列にしてください`);
  });
}
for (const f of fs.readdirSync(dir)) {
  if (f !== 'index.json' && f.endsWith('.json') && !files.includes(f)) warns.push(`${f}: index.json に載っていません（アプリに取り込まれません）`);
}

const photoDir = path.join(dir, 'photos');
if (fs.existsSync(photoDir)) {
  for (const f of fs.readdirSync(photoDir)) {
    if (!usedPhotos.has(`photos/${f}`)) warns.push(`photos/${f}: どの登録データからも使われていません（不要なら削除）`);
  }
}

warns.forEach((w) => console.log('注意:', w));
errors.forEach((m) => console.log('エラー:', m));
console.log(errors.length ? `\n${errors.length}件のエラーがあります` : `OK（${files.length}ファイル）`);
process.exit(errors.length ? 1 : 0);
