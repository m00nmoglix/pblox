/**
 * launcher.mjs — единый тул для запуска сервера, туннелей (cloudflared / ngrok),
 * импорта морфов, анимаций (включая парные M/W) и проверки ассетов.
 *
 * Запуск:
 *   node tools/launcher.mjs
 *   node tools/launcher.mjs --start
 *   node tools/launcher.mjs --cloudflared
 *   node tools/launcher.mjs --ngrok
 *   node tools/launcher.mjs --status
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractAnimFoldersFromRbx } from './rbx-anim.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(WEB_DIR, 'assets');
const MORPHS_PATH = path.join(ASSETS_DIR, 'morphs.json');
const WOWIE_PATH = path.join(ASSETS_DIR, 'wowie-anims.json');
const MESHES_DIR = path.join(ASSETS_DIR, 'meshes');
const PORT = Number(process.env.PORT) || 8080;

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((res) => rl.question(q, (a) => res(a.trim())));

function startServerProcess() {
  const srv = spawn(process.execPath, ['--max-old-space-size=4096', 'server/index.js'], {
    cwd: WEB_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  srv.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  srv.on('exit', (code) => console.log(`[server] exited (${code})`));
  return srv;
}

function runCloudflared() {
  console.log('\n[cloudflared] Запуск туннеля на http://localhost:' + PORT + ' ...');
  const srv = startServerProcess();
  const cf = spawn('cloudflared', ['tunnel', '--url', `http://localhost:${PORT}`], {
    cwd: WEB_DIR,
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const onData = (d) => {
    const txt = d.toString();
    process.stdout.write(txt);
    const m = txt.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (m) {
      console.log(`\n========================================`);
      console.log(`  PUBLIC URL (Cloudflared): ${m[0]}`);
      console.log(`========================================\n`);
    }
  };
  cf.stdout.on('data', onData);
  cf.stderr.on('data', onData);
  cf.on('error', (err) => console.error('[cloudflared] Ошибка запуска (установлен ли cloudflared в PATH?):', err.message));
  process.on('SIGINT', () => {
    cf.kill();
    srv.kill();
    process.exit(0);
  });
}

function runNgrok() {
  console.log('\n[ngrok] Запуск туннеля на порт ' + PORT + ' ...');
  const srv = startServerProcess();
  const ng = spawn('ngrok', ['http', String(PORT)], {
    cwd: WEB_DIR,
    shell: true,
    stdio: 'inherit',
  });
  ng.on('error', (err) => console.error('[ngrok] Ошибка запуска (установлен ли ngrok в PATH?):', err.message));

  let attempts = 0;
  const poll = setInterval(async () => {
    attempts++;
    if (attempts > 25) { clearInterval(poll); return; }
    try {
      const r = await fetch('http://127.0.0.1:4040/api/tunnels');
      if (r.ok) {
        const j = await r.json();
        const url = j.tunnels?.[0]?.public_url;
        if (url) {
          clearInterval(poll);
          console.log(`\n========================================`);
          console.log(`  PUBLIC URL (ngrok): ${url}`);
          console.log(`========================================\n`);
        }
      }
    } catch { /* wait */ }
  }, 800);

  process.on('SIGINT', () => {
    clearInterval(poll);
    ng.kill();
    srv.kill();
    process.exit(0);
  });
}

async function importMorphsFromFile(filePath) {
  const clean = filePath.replace(/^["']|["']$/g, '');
  if (!fs.existsSync(clean)) {
    console.log('Файл не найден:', clean);
    return;
  }
  const buf = fs.readFileSync(clean);
  if (clean.toLowerCase().endsWith('.json')) {
    const incoming = JSON.parse(buf.toString('utf8'));
    const list = Array.isArray(incoming) ? incoming : (incoming.morphs || []);
    const current = JSON.parse(fs.readFileSync(MORPHS_PATH, 'utf8'));
    const existingNames = new Set((current.morphs || []).map((m) => `${m.slot}:${m.name}`));
    let added = 0;
    for (const m of list) {
      const k = `${m.slot}:${m.name}`;
      if (!existingNames.has(k)) {
        current.morphs.push(m);
        existingNames.add(k);
        added++;
      }
    }
    fs.writeFileSync(MORPHS_PATH, JSON.stringify(current));
    console.log(`Импортировано новых морфов из JSON: ${added}`);
    return;
  }

  // .rbxm / .rbxlx / .rbxl — отправляем на локальный API /api/import или парсим через parseRbxm
  try {
    const res = await fetch(`http://localhost:${PORT}/api/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': path.basename(clean) },
      body: buf,
    });
    if (res.ok) {
      const data = await res.json();
      console.log('Импорт через сервер завершён:', data);
      return;
    }
  } catch { /* server not running, parse locally */ }

  console.log('Для импорта .rbxm/.rbxlx запусти сервер (пункт 1) и повтори, либо используй .json.');
}

async function importAnimations(filePath, { paired = false } = {}) {
  const clean = filePath.replace(/^["']|["']$/g, '');
  if (!fs.existsSync(clean)) {
    console.log('Файл не найден:', clean);
    return;
  }
  const wowie = fs.existsSync(WOWIE_PATH)
    ? JSON.parse(fs.readFileSync(WOWIE_PATH, 'utf8'))
    : { anims: {}, lists: { All_List: [], Men_List: [], Women_List: [], Plus_List: [], Emote_List: [] } };

  wowie.lists.Men_List = wowie.lists.Men_List || [];
  wowie.lists.Women_List = wowie.lists.Women_List || [];
  wowie.lists.All_List = wowie.lists.All_List || [];
  wowie.lists.Emote_List = wowie.lists.Emote_List || [];

  let addedAnims = 0;
  let addedPairs = 0;

  if (/\.(rbxm|rbxmx|rbxlx)$/i.test(clean)) {
    const buf = fs.readFileSync(clean);
    const folders = extractAnimFoldersFromRbx(buf);
    if (!folders.length) {
      console.log('В файле не найдено ни одной KeyframeSequence!');
      return;
    }
    console.log('\nНайденные папки с анимациями:');
    folders.forEach((f, idx) => {
      console.log(`  [${idx + 1}] ${f.folderPath} (${f.anims.length} анимок)`);
    });

    const isPairAns = await ask('\nИмпортировать как парные (M + F)? [y/n]: ');
    if (isPairAns.toLowerCase() === 'y' || isPairAns.toLowerCase() === 'д') {
      const mIdx = Number(await ask('Номер папки для M (мужские): ')) - 1;
      const fIdx = Number(await ask('Номер папки для F (женские): ')) - 1;
      const mFolder = folders[mIdx];
      const fFolder = folders[fIdx];
      if (!mFolder || !fFolder) {
        console.log('Неверный номер папки.');
        return;
      }
      const pairCount = Math.max(mFolder.anims.length, fFolder.anims.length);
      for (let i = 0; i < pairCount; i++) {
        const mAnim = mFolder.anims[i];
        const fAnim = fFolder.anims[i] || mAnim;
        if (!mAnim && !fAnim) continue;
        const baseLabel = (mAnim?.name || fAnim?.name || `Anim_${i + 1}`).replace(/\d+$/, '');
        const mId = `rbx_${Date.now()}_m_${i}`;
        const fId = `rbx_${Date.now()}_f_${i}`;
        if (mAnim) {
          wowie.anims[mId] = { loop: mAnim.loop, length: mAnim.length, frames: mAnim.frames };
          wowie.lists.Men_List.push({ id: mId, label: `${baseLabel}1`, color: '#9196ff', order: wowie.lists.Men_List.length });
          wowie.lists.All_List.push({ id: mId, label: `${baseLabel} (M)`, color: '#9196ff', order: wowie.lists.All_List.length });
          addedAnims++;
        }
        if (fAnim) {
          wowie.anims[fId] = { loop: fAnim.loop, length: fAnim.length, frames: fAnim.frames };
          wowie.lists.Women_List.push({ id: fId, label: `${baseLabel}2`, color: '#ff91bd', order: wowie.lists.Women_List.length });
          wowie.lists.All_List.push({ id: fId, label: `${baseLabel} (F)`, color: '#ff91bd', order: wowie.lists.All_List.length });
          addedAnims++;
        }
        addedPairs++;
      }
      fs.writeFileSync(WOWIE_PATH, JSON.stringify(wowie));
      console.log(`Импортировано пар: ${addedPairs} (${addedAnims} анимок) -> ${WOWIE_PATH}`);
      return;
    }

    // Одиночные анимации без пары
    const selIdx = Number(await ask('Номер папки (или 0 для всех): ')) - 1;
    const targetFolders = selIdx >= 0 && folders[selIdx] ? [folders[selIdx]] : folders;
    const listChoice = await ask('В какой список добавить? [1=Emote_List, 2=All_List, 3=Men_List, 4=Women_List] (по умолч. 1): ');
    const listMap = { '1': 'Emote_List', '2': 'All_List', '3': 'Men_List', '4': 'Women_List' };
    const listKey = listMap[listChoice] || 'Emote_List';
    const colMap = { Emote_List: '#cc91ff', All_List: '#ffffff', Men_List: '#9196ff', Women_List: '#ff91bd' };

    for (const folder of targetFolders) {
      for (let i = 0; i < folder.anims.length; i++) {
        const a = folder.anims[i];
        const id = `rbx_${Date.now()}_${addedAnims}`;
        wowie.anims[id] = { loop: a.loop, length: a.length, frames: a.frames };
        wowie.lists[listKey].push({ id, label: a.name, color: colMap[listKey], order: wowie.lists[listKey].length });
        if (listKey !== 'All_List') {
          wowie.lists.All_List.push({ id, label: a.name, color: colMap[listKey], order: wowie.lists.All_List.length });
        }
        addedAnims++;
      }
    }
    fs.writeFileSync(WOWIE_PATH, JSON.stringify(wowie));
    console.log(`Импортировано одиночных анимаций: ${addedAnims} в ${listKey} -> ${WOWIE_PATH}`);
    return;
  }

  const data = JSON.parse(fs.readFileSync(clean, 'utf8'));

  if (paired && data.male && data.female) {
    // Формат парной анимации: { name, male: { id, anim }, female: { id, anim } }
    const mId = String(data.male.id || `m_${Date.now()}`);
    const fId = String(data.female.id || `f_${Date.now()}`);
    const label = String(data.name || 'Custom Pair');
    if (data.male.anim) wowie.anims[mId] = data.male.anim;
    if (data.female.anim) wowie.anims[fId] = data.female.anim;
    wowie.lists.Men_List = wowie.lists.Men_List || [];
    wowie.lists.Women_List = wowie.lists.Women_List || [];
    wowie.lists.All_List = wowie.lists.All_List || [];
    wowie.lists.Men_List.push({ id: mId, label: `${label}1`, color: '#9196ff', order: wowie.lists.Men_List.length });
    wowie.lists.Women_List.push({ id: fId, label: `${label}2`, color: '#ff91bd', order: wowie.lists.Women_List.length });
    wowie.lists.All_List.push({ id: mId, label: `${label} (M)`, color: '#9196ff', order: wowie.lists.All_List.length });
    wowie.lists.All_List.push({ id: fId, label: `${label} (F)`, color: '#ff91bd', order: wowie.lists.All_List.length });
    addedAnims += 2;
    addedPairs += 1;
  } else {
    const incomingAnims = data.anims || (data.frames ? { [data.id || path.basename(clean, '.json')]: data } : data);
    for (const [id, anim] of Object.entries(incomingAnims)) {
      if (anim && typeof anim === 'object' && Array.isArray(anim.frames)) {
        wowie.anims[id] = anim;
        addedAnims++;
      }
    }
    if (data.lists) {
      for (const [listName, arr] of Object.entries(data.lists)) {
        if (!Array.isArray(arr)) continue;
        wowie.lists[listName] = wowie.lists[listName] || [];
        const existing = new Set(wowie.lists[listName].map((x) => String(x.id)));
        for (const item of arr) {
          if (!existing.has(String(item.id))) {
            wowie.lists[listName].push(item);
            existing.add(String(item.id));
          }
        }
      }
    }
  }

  fs.writeFileSync(WOWIE_PATH, JSON.stringify(wowie));
  console.log(`Импортировано анимаций: ${addedAnims}, пар M/W: ${addedPairs} -> ${WOWIE_PATH}`);
}

function showStatus() {
  const morphs = fs.existsSync(MORPHS_PATH) ? JSON.parse(fs.readFileSync(MORPHS_PATH, 'utf8')).morphs || [] : [];
  const wowie = fs.existsSync(WOWIE_PATH) ? JSON.parse(fs.readFileSync(WOWIE_PATH, 'utf8')) : { anims: {} };
  const meshCount = fs.existsSync(MESHES_DIR) ? fs.readdirSync(MESHES_DIR).length : 0;
  console.log('\n=== Статус проекта ===');
  console.log(`Морфов в morphs.json:   ${morphs.length}`);
  console.log(`Анимаций в wowie-anims: ${Object.keys(wowie.anims || {}).length}`);
  console.log(`Файлов в assets/meshes: ${meshCount}`);
  console.log('======================\n');
}

async function main() {
  const arg = process.argv[2];
  if (arg === '--start') { rl.close(); startServerProcess(); return; }
  if (arg === '--cloudflared') { rl.close(); runCloudflared(); return; }
  if (arg === '--ngrok') { rl.close(); runNgrok(); return; }
  if (arg === '--status') { showStatus(); rl.close(); return; }

  console.log(`
╔══════════════════════════════════════════════════════╗
║            MORPH-TEST LAUNCHER & IMPORTER            ║
╠══════════════════════════════════════════════════════╣
║  1. Запустить сервер (http://localhost:${PORT})         ║
║  2. Запустить + Cloudflared туннель                  ║
║  3. Запустить + Ngrok туннель                        ║
║  4. Импортировать морфы (JSON / .rbxm)               ║
║  5. Импортировать анимации (.rbxm / .rbxmx / .json) ║
║  6. Импортировать парную анимацию M + W (JSON)       ║
║  7. Показать статус ассетов                          ║
║  0. Выход                                            ║
╚══════════════════════════════════════════════════════╝`);

  const choice = await ask('Выбери действие [0-7]: ');
  if (choice === '1') {
    rl.close();
    startServerProcess();
  } else if (choice === '2') {
    rl.close();
    runCloudflared();
  } else if (choice === '3') {
    rl.close();
    runNgrok();
  } else if (choice === '4') {
    const p = await ask('Путь к файлу морфов (.json / .rbxm): ');
    await importMorphsFromFile(p);
    rl.close();
  } else if (choice === '5') {
    const p = await ask('Путь к файлу анимаций (.rbxm / .rbxmx / .json): ');
    await importAnimations(p, { paired: false });
    rl.close();
  } else if (choice === '6') {
    const p = await ask('Путь к JSON парной анимации ({ name, male, female }): ');
    await importAnimations(p, { paired: true });
    rl.close();
  } else if (choice === '7') {
    showStatus();
    rl.close();
  } else {
    rl.close();
  }
}

main();
