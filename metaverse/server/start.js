// 起動用のファイル（npm start）
// DATABASE_URL があれば、保存されているデータを読み戻してからサーバーを起動する。
const path = require('path');
const snapshot = require('./pgsnapshot');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'app.db');

(async () => {
  if (snapshot.enabled) {
    const r = await snapshot.restore(DB_PATH);
    console.log(r === 'restored' ? '保存されているデータを読み込みました' : 'データベースは空です（はじめての起動）');
  } else {
    console.log('DATABASE_URL が未設定のため、データはこのサーバーの中だけに保存されます');
  }
  // 全国の塾：塾の一覧（運営）と、塾ごとのデータベースも読み戻す
  if (snapshot.enabled) {
    const fs = require('fs');
    const pPath = path.join(path.dirname(DB_PATH), 'platform.db');
    if ((await snapshot.restore(pPath, 'platform')) === 'restored') {
      const { DatabaseSync } = require('node:sqlite');
      const p = new DatabaseSync(pPath);
      let nums = [];
      try { nums = p.prepare('SELECT num FROM schools').all().map(r => r.num); } finally { p.close(); }
      for (const n of nums) {
        const f = path.join(path.dirname(DB_PATH), 'schools', `${n}.db`);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        await snapshot.restore(f, 't' + n);
      }
      if (nums.length) console.log(`ほかの塾のデータを読み込みました（${nums.length}塾）`);
    }
  }
  process.env.DB_PATH = DB_PATH;
  const { db } = require('./db');
  const app = require('./server');
  const PORT = Number(process.env.PORT || 3000);
  app.createServer().listen(PORT, () => console.log(`三浦塾メタバース: http://localhost:${PORT}`));
  snapshot.startAutoSave(db);
})().catch((e) => {
  console.error(e.message);
  process.exit(1); // データを読めないまま起動すると、保存済みのデータを空で上書きしてしまうため止める
});
