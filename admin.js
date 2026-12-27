'use strict';
// 저장소 주소는 GitHub Pages 주소(사용자.github.io/저장소)에서 자동으로 알아냅니다.
const owner = location.hostname.split('.')[0];
const repo = location.pathname.split('/')[1];
const API = `https://api.github.com/repos/${owner}/${repo}`;
const KEY = `selfmarket-admin:${owner}/${repo}`;
const CHUNK = 20 * 1024 * 1024; // GitHub blob 한도(100MB)보다 넉넉히 작게 나눕니다.
const MAX = 500e6;
const $ = id => document.getElementById(id);
let token = localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || '';
let releases = [];
let picked = [];
let busy = false;

$('repoName').textContent = repo;
$('newToken').href = 'https://github.com/settings/personal-access-tokens/new?' + new URLSearchParams({
  name: 'selfmarket-admin', description: '앙스마켓 관리자 화면 업로드용', target_name: owner, expires_in: '366', contents: 'write',
});

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(text, cls, onclick) {
  const b = el('button', `b ${cls}`, text);
  b.type = 'button';
  b.onclick = onclick;
  return b;
}
const size = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
const date = s => new Date(s).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const title = r => (r.name || r.tag_name).trim();
const when = r => r.published_at || r.created_at;
// 앱 이름을 바꾸면 태그의 이름과 달라지므로, 그때는 숫자로 시작하는 부분부터 버전으로 봅니다.
const version = r => {
  const own = title(r).replace(/\s+/g, '-') + '-';
  return r.tag_name.startsWith(own) ? r.tag_name.slice(own.length) : r.tag_name.replace(/^.*?-(?=v?\d)/, '');
};
const count = n => n.toLocaleString('ko-KR');
const downloads = list => list.flatMap(r => r.assets).reduce((n, a) => n + a.download_count, 0);
const bytes = r => r.assets.reduce((n, a) => n + a.size, 0);

class ApiError extends Error {
  constructor(status) {
    super({
      0: '인터넷 연결을 확인해 주세요.',
      401: '액세스 키가 틀렸거나 만료됐어요. 새 키로 다시 로그인해 주세요.',
      403: '이 키에 권한이 없거나 GitHub 사용 한도에 걸렸어요. Contents 권한이 Read and write인지 확인해 주세요.',
      404: '저장소나 파일을 찾지 못했어요. 키를 만들 때 이 저장소를 선택했는지 확인해 주세요.',
    }[status] || `GitHub 오류가 났어요 (${status}). 잠시 후 다시 시도해 주세요.`);
    this.status = status;
  }
}

// fetch는 업로드 진행률을 알려주지 않아 XMLHttpRequest를 씁니다.
function api(method, path, body, onprogress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    // 목록이 브라우저 캐시에 남아 방금 바꾼 내용이 안 보이는 일을 막습니다.
    x.open(method, API + path + (method === 'GET' ? `${path.includes('?') ? '&' : '?'}_=${Date.now()}` : ''));
    x.setRequestHeader('Authorization', `Bearer ${token}`);
    x.setRequestHeader('Accept', 'application/vnd.github+json');
    if (onprogress) x.upload.onprogress = e => e.lengthComputable && onprogress(e.loaded / e.total);
    x.onload = () => {
      if (x.status < 200 || x.status > 299) return reject(new ApiError(x.status));
      resolve(x.responseText ? JSON.parse(x.responseText) : null);
    };
    x.onerror = () => reject(new ApiError(0));
    x.send(body ? JSON.stringify(body) : null);
  });
}

/* 로그인 */
function show(loggedIn) {
  $('login').hidden = loggedIn;
  $('app').hidden = !loggedIn;
}
function logout(message = '') {
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
  token = '';
  releases = [];
  if (!message) view = { page: 'list' };
  render();
  $('loginErr').textContent = message;
  show(false);
}
$('logout').onclick = () => logout();
$('loginForm').onsubmit = async e => {
  e.preventDefault();
  const submit = e.submitter;
  submit.disabled = true;
  $('loginErr').textContent = '';
  token = $('token').value.trim();
  try {
    // 어디에도 연결되지 않는 작은 데이터를 써 보고 쓰기 권한을 확인합니다.
    await api('POST', '/git/blobs', { content: 'ok', encoding: 'utf-8' });
    ($('keep').checked ? localStorage : sessionStorage).setItem(KEY, token);
    $('token').value = '';
    show(true);
    await load();
  } catch (err) {
    logout(err.message);
  } finally {
    submit.disabled = false;
  }
};

/* 화면 이동: 휴대폰의 뒤로 가기가 되도록 방문 기록에 남깁니다. */
let view = { page: 'list' };
function draw() {
  if (view.page === 'app' && !appsByName().has(view.name)) view = { page: 'list' };
  for (const p of ['list', 'app', 'upload']) $(`v-${p}`).hidden = view.page !== p;
  document.querySelectorAll('.side [data-go]').forEach(b => {
    if (b.dataset.go === (view.page === 'upload' ? 'upload' : 'list')) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (view.page === 'app') drawApp(view.name);
  if (view.page === 'upload') drawUpIcon();
}
function go(page, name) {
  if (page !== view.page || name !== view.name) history.pushState({ page, name }, '');
  view = { page, name };
  draw();
  scrollTo(0, 0);
}
addEventListener('popstate', e => { view = e.state || { page: 'list' }; draw(); });
document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));

let snackTimer;
function snack(text) {
  $('snack').textContent = text;
  $('snack').hidden = false;
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => $('snack').hidden = true, 5000);
}

/* 목록 */
async function load() {
  if (!releases.length) $('listMsg').textContent = '불러오는 중…';
  try {
    const all = [];
    for (let page = 1; ; page++) {
      const part = await api('GET', `/releases?per_page=100&page=${page}`);
      all.push(...part);
      if (part.length < 100) break;
    }
    icons = await readIcons().catch(() => icons); // 아이콘을 못 읽어도 목록은 보여줍니다.
    releases = all.filter(r => !r.draft).sort((a, b) => when(b).localeCompare(when(a)));
    render();
  } catch (err) {
    if (err.status === 401) return logout(err.message);
    $('listMsg').textContent = err.message;
    if (releases.length) snack(err.message);
  }
}

// 버전이 바뀌어도 그대로인 앱별 링크입니다. 열면 다운로드 화면이 그때의 최신 파일을 내려받습니다.
// 한 앱에 파일이 여러 개면 확장자로 구분합니다.
const ext = a => a.name.split('.').pop().toLowerCase();
function appLink(name, asset, assets) {
  const url = new URL('./', location.href);
  url.search = `app=${encodeURIComponent(name)}` + (assets.length > 1 ? `&file=${encodeURIComponent(ext(asset))}` : '');
  return url.href;
}
async function copy(url) {
  try {
    if (window.SelfMarketApp) window.SelfMarketApp.copy(url);
    else await navigator.clipboard.writeText(url);
    snack('링크를 복사했어요. 항상 최신 버전을 내려받는 링크예요.');
  } catch { prompt('이 링크를 복사하세요', url); }
}

function appsByName() {
  const m = new Map();
  releases.forEach(r => m.set(title(r), [...(m.get(title(r)) || []), r]));
  return m;
}

// icons.json에는 "앱 이름 → 그림 파일"이 들어 있습니다. 그림이 없거나 못 불러오면 이름의 첫 글자를 보여줍니다.
let icons = {};
function icon(name) {
  let n = 0;
  for (const c of name) n = (n * 7 + c.codePointAt(0)) % 1009;
  const e = el('span', `icon c${n % 6}`, [...name][0].toUpperCase());
  e.setAttribute('aria-hidden', 'true');
  if (Object.hasOwn(icons, name)) {
    const img = el('img');
    img.alt = '';
    img.onerror = () => img.remove();
    img.src = iconData.get(name) || icons[name];
    e.append(img);
  }
  return e;
}

/* 앱 아이콘 */
const BRANCH = 'main'; // GitHub Pages가 보여주는 브랜치
const iconData = new Map(); // 방금 넣은 그림. 홈페이지에 반영되기까지 1분쯤 걸려 그동안 대신 보여줍니다.
let newIcon = null; // 업로드 화면에서 고른 그림

// 최신 icons.json을 읽어 change로 고친 뒤, 그림 파일과 함께 커밋 하나로 저장합니다.
async function saveIcons(message, change) {
  for (let left = 2; ; left--) {
    const { object: { sha: parent } } = await api('GET', `/git/ref/heads/${BRANCH}`);
    const { tree: { sha: base } } = await api('GET', `/git/commits/${parent}`);
    const next = await readIcons();
    const files = await change(next);
    const text = JSON.stringify(next, null, 1) + '\n';
    const { sha: tree } = await api('POST', '/git/trees', { base_tree: base, tree: [...files, { path: 'icons.json', mode: '100644', type: 'blob', content: text }] });
    const commit = await api('POST', '/git/commits', { message, tree, parents: [parent] });
    try {
      await api('PATCH', `/git/refs/heads/${BRANCH}`, { sha: commit.sha });
      icons = next;
      return;
    } catch (err) {
      if (err.status !== 422 || !left) throw err; // 그사이 다른 변경이 있었으면 다시 읽고 저장합니다.
    }
  }
}
async function readIcons() {
  try {
    const { content } = await api('GET', `/contents/icons.json?ref=${BRANCH}`);
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(content.replace(/\s/g, '')), c => c.charCodeAt(0))));
  } catch (err) {
    if (err.status === 404) return {};
    throw err;
  }
}
const removed = path => ({ path, mode: '100644', type: 'blob', sha: null });
async function setIcon(name, dataUrl) {
  const { sha } = await api('POST', '/git/blobs', { content: dataUrl.split(',')[1], encoding: 'base64' });
  // 그림이 바뀌면 파일 이름도 바뀌어, 저장해 둔 옛 그림이 보이지 않습니다.
  const path = `icons/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.png`;
  iconData.set(name, dataUrl);
  try {
    await saveIcons(`아이콘: ${name}`, async map => {
      const old = map[name];
      map[name] = path;
      return [{ path, mode: '100644', type: 'blob', sha }, ...(old ? [removed(old)] : [])];
    });
  } catch (err) {
    iconData.delete(name);
    throw err;
  }
}
async function removeIcon(name) {
  await saveIcons(`아이콘 삭제: ${name}`, async map => {
    const old = map[name];
    delete map[name];
    return old ? [removed(old)] : [];
  });
  iconData.delete(name);
}

// 가운데를 정사각형으로 잘라 256px PNG로 바꿉니다.
async function readIcon(file) {
  const img = new Image();
  img.src = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
  await img.decode();
  const canvas = el('canvas'), side = Math.min(img.naturalWidth, img.naturalHeight);
  canvas.width = canvas.height = 256;
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
  return canvas.toDataURL('image/png');
}
let onIcon;
function pickIcon(work) {
  onIcon = work;
  $('iconFile').value = '';
  $('iconFile').click();
}
$('iconFile').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  let data;
  try { data = await readIcon(file); } catch { return snack('그림을 읽지 못했어요. PNG나 JPG 파일을 골라 주세요.'); }
  onIcon(data);
};
async function changeIcon(b, work, done) {
  b.disabled = true;
  try {
    await work();
    snack(done);
    render();
  } catch (err) {
    snack(err.message);
  } finally {
    b.disabled = false;
  }
}
function drawUpIcon() {
  const name = $('name').value.trim(), e = icon(name || '?');
  if (newIcon) {
    const img = el('img');
    img.alt = '';
    img.src = newIcon;
    e.replaceChildren(img);
  }
  $('upIcon').replaceChildren(e);
}
$('upIconPick').onclick = () => pickIcon(data => { newIcon = data; drawUpIcon(); });
$('name').oninput = drawUpIcon;

function render() {
  const apps = appsByName();
  $('names').replaceChildren(...[...apps.keys()].map(n => { const o = el('option'); o.value = n; return o; }));
  $('summary').textContent = apps.size ? `앱 ${apps.size}개 · 전체 다운로드 ${count(downloads(releases))}회` : '';
  const q = $('q').value.trim().toLowerCase();
  const shown = [...apps].filter(([name]) => name.toLowerCase().includes(q));
  $('listMsg').textContent = shown.length ? '' : apps.size ? '찾는 앱이 없어요.' : '아직 올린 앱이 없어요. 첫 앱을 올려 보세요.';
  $('list').replaceChildren(...shown.map(([name, versions]) => {
    const row = el('button', 'item'), text = el('span', 'text'), latest = versions[0];
    row.type = 'button';
    text.append(el('span', 'title', name), el('span', 'sub', `${version(latest)} · ${size(bytes(latest))}`), el('span', 'sub', `${date(when(latest))} 업데이트`));
    const n = el('span', 'num');
    n.append(el('b', '', count(downloads(versions))), el('span', 'sub', '다운로드'));
    row.append(icon(name), text, n);
    row.onclick = () => go('app', name);
    return row;
  }));
  draw();
}
$('q').oninput = () => { if (view.page !== 'list') go('list'); render(); };

function drawApp(name) {
  const versions = appsByName().get(name), latest = versions[0];
  const back = button('', 'back', () => go('list'));
  back.setAttribute('aria-label', '내 앱으로 돌아가기');
  back.innerHTML = '<svg aria-hidden="true"><use href="#i-back"/></svg>';

  const hero = el('div', 'hero'), names = el('div', 'text');
  names.append(el('h1', '', name), el('p', 'sub', `${date(when(latest))} 업데이트`));
  hero.append(icon(name), names);

  const stats = el('dl', 'stats');
  [['다운로드', `${count(downloads(versions))}회`], ['최신 버전', version(latest)], ['크기', size(bytes(latest))], ['버전 수', `${versions.length}개`]].forEach(([k, v]) => {
    const d = el('div');
    d.append(el('dt', '', k), el('dd', '', v));
    stats.append(d);
  });

  const actions = el('div', 'actions');
  actions.append(button('새 버전 올리기', 'p', () => {
    if (!busy) $('name').value = name;
    go('upload');
    $('ver').focus();
  }), button(Object.hasOwn(icons, name) ? '아이콘 바꾸기' : '아이콘 넣기', '', e => {
    const b = e.currentTarget;
    pickIcon(data => changeIcon(b, () => setIcon(name, data), '아이콘을 넣었어요. 다운로드 화면에는 1분쯤 뒤에 나타나요.'));
  }), ...(Object.hasOwn(icons, name) ? [button('아이콘 빼기', '', e => changeIcon(e.currentTarget, () => removeIcon(name), '아이콘을 뺐어요.'))] : []),
  button('이름 바꾸기', '', () => openRename(name, versions)));

  const history = el('section');
  history.append(el('h2', '', '버전 기록'), ...versions.map((r, i) => versionRow(r, i === 0)));
  $('v-app').replaceChildren(back, hero, stats, actions, history);
}

function versionRow(r, latest) {
  const row = el('article', 'ver'), head = el('div', 'vh'), info = el('div'), actions = el('div', 'links');
  info.append(el('b', '', version(r)));
  if (latest) info.append(el('span', 'chip', '최신'));
  info.append(el('div', 'sub', `${date(when(r))} · 다운로드 ${count(downloads([r]))}회`));
  actions.append(button('설명 수정', 't', () => openNotes(r)), button('삭제', 't red', () => openDelete(r)));
  head.append(info, actions);
  row.append(head);
  if (r.body && r.body.trim()) row.append(el('p', 'notes', r.body.trim()));
  r.assets.forEach(a => {
    const file = el('div', 'file'), text = el('div', 'text');
    text.append(el('div', '', a.label || a.name), el('div', 'sub', size(a.size)));
    file.append(text);
    if (latest) file.append(button('링크 복사', '', () => copy(appLink(title(r), a, r.assets))));
    row.append(file);
  });
  return row;
}

/* 수정, 삭제 */
let target, save;
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
function openEdit(heading, field, value, work) {
  $('editTitle').textContent = heading;
  $('eNameRow').hidden = field !== 'eName';
  $('eNotesRow').hidden = field !== 'eNotes';
  $('eName').required = field === 'eName';
  $(field).value = value;
  $('editErr').textContent = '';
  save = work;
  $('edit').showModal();
  $(field).focus();
}
function openNotes(r) {
  openEdit(`${title(r)} ${version(r)}`, 'eNotes', r.body || '', async () => {
    await api('PATCH', `/releases/${r.id}`, { body: $('eNotes').value });
    snack('설명을 바꿨어요.');
  });
}
function openRename(name, versions) {
  openEdit('이름 바꾸기', 'eName', name, async () => {
    const to = $('eName').value.trim();
    if (!to) throw new Error('앱 이름을 입력해 주세요.');
    if (to === name) return;
    if (appsByName().has(to)) throw new Error('같은 이름의 앱이 이미 있어요.');
    // 한 앱으로 계속 묶이도록 모든 버전의 이름을 함께 바꿉니다.
    for (const r of versions) await api('PATCH', `/releases/${r.id}`, { name: to });
    if (Object.hasOwn(icons, name)) {
      await saveIcons(`아이콘 이름 바꾸기: ${to}`, async map => { map[to] = map[name]; delete map[name]; return []; });
      if (iconData.has(name)) iconData.set(to, iconData.get(name));
      iconData.delete(name);
    }
    view = { page: 'app', name: to };
    history.replaceState(view, '');
    snack('이름을 바꿨어요.');
  });
}
function openDelete(r) {
  target = r;
  $('delText').textContent = `${title(r)} ${version(r)}의 파일과 다운로드 링크가 사라져요. 되돌릴 수 없어요.`;
  $('delErr').textContent = '';
  $('del').showModal();
}
async function submitDialog(e, dialog, errorId, work) {
  e.preventDefault();
  const submit = e.submitter;
  submit.disabled = true;
  try {
    await work();
    $(dialog).close();
    await load();
  } catch (err) {
    $(errorId).textContent = err.message;
  } finally {
    submit.disabled = false;
  }
}
$('editForm').onsubmit = e => submitDialog(e, 'edit', 'editErr', () => save());
$('delForm').onsubmit = e => submitDialog(e, 'del', 'delErr', async () => {
  await api('DELETE', `/releases/${target.id}`);
  // 태그가 남으면 같은 버전을 다시 올릴 수 없습니다. 이미 없으면 넘어갑니다.
  await api('DELETE', `/git/refs/tags/${encodeURIComponent(target.tag_name)}`).catch(() => {});
  snack('삭제했어요.');
});

/* 파일 고르기 */
function pick(list) {
  picked.push(...list);
  $('files').value = '';
  drawPicked();
}
function drawPicked() {
  $('picked').replaceChildren(...picked.map((f, i) => {
    const li = el('li');
    li.append(el('span', '', `${f.name} (${size(f.size)})`), button('빼기', 't red', () => { picked.splice(i, 1); drawPicked(); }));
    return li;
  }));
}
$('files').onchange = e => pick(e.target.files);
['dragenter', 'dragover'].forEach(t => $('drop').addEventListener(t, e => { e.preventDefault(); $('drop').classList.add('over'); }));
['dragleave', 'drop'].forEach(t => $('drop').addEventListener(t, e => { e.preventDefault(); $('drop').classList.remove('over'); }));
$('drop').addEventListener('drop', e => { if (!busy) pick(e.dataTransfer.files); });
// 파일을 칸 밖에 놓았을 때 브라우저가 파일을 열며 화면을 떠나지 않게 합니다.
['dragover', 'drop'].forEach(t => addEventListener(t, e => e.preventDefault()));

/* 업로드 */
const slug = s => s.trim().replace(/[\s~^:?*[\]\\/@{}"'<>|#%&]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[-.]+|[-.]+$/g, '');

// GitHub는 파일 이름의 한글을 지우므로 영어 이름으로 바꾸고, 원래 이름은 화면 표시용으로 남깁니다.
function safeNames(files, ver) {
  const used = new Set();
  return files.map(f => {
    const dot = f.name.lastIndexOf('.');
    const clean = s => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
    const ext = dot > 0 ? clean(f.name.slice(dot + 1)) : '';
    const stem = dot > 0 ? f.name.slice(0, dot) : f.name;
    let base = clean(stem);
    if (!/[A-Za-z]/.test(base)) base = `app-${clean(ver) || 'file'}`;
    let name, n = 1;
    do { name = base + (n > 1 ? `-${n}` : '') + (ext ? `.${ext}` : ''); n++; } while (used.has(name.toLowerCase()));
    used.add(name.toLowerCase());
    return name;
  });
}

const base64 = blob => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => reject(new Error('파일을 읽지 못했어요. 파일을 다시 골라 주세요.'));
  r.readAsDataURL(blob);
});

const exists = path => api('GET', path).then(() => true, err => { if (err.status === 404) return false; throw err; });

function say(text, bad = false) {
  $('upMsg').textContent = text;
  $('upMsg').classList.toggle('bad', bad);
}

async function upload(name, ver, notes, files, replace) {
  const tag = `${slug(name)}-${slug(ver)}`;
  if (await exists(`/git/ref/tags/${encodeURIComponent(tag)}`)) throw new Error('이미 올린 버전이에요. 버전을 바꾸거나 기존 버전을 먼저 삭제해 주세요.');

  const total = files.reduce((n, f) => n + f.size, 0);
  const names = safeNames(files, ver);
  const tree = [], manifest = { tag, title: name, notes, replace, files: [] };
  let done = 0;
  for (const [i, f] of files.entries()) {
    const parts = Math.ceil(f.size / CHUNK);
    for (let p = 0; p < parts; p++) {
      const part = f.slice(p * CHUNK, (p + 1) * CHUNK);
      const blob = await api('POST', '/git/blobs', { content: await base64(part), encoding: 'base64' }, ratio => {
        const r = (done + part.size * ratio) / total;
        $('bar').value = r;
        say(`올리는 중… ${Math.floor(r * 100)}%`);
      });
      done += part.size;
      tree.push({ path: `${i}-${p}`, mode: '100644', type: 'blob', sha: blob.sha });
    }
    manifest.files.push({ name: names[i], label: f.name, size: f.size, parts });
  }

  say('게시하는 중… 1분 정도 걸려요.');
  $('bar').removeAttribute('value');
  tree.push({ path: 'manifest.json', mode: '100644', type: 'blob', content: JSON.stringify(manifest) });
  const { sha: treeSha } = await api('POST', '/git/trees', { tree });
  const commit = await api('POST', '/git/commits', { message: `업로드: ${tag}`, tree: treeSha, parents: [] });
  const branch = `upload/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  await api('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
  try {
    await api('POST', '/dispatches', { event_type: 'publish', client_payload: { branch } });
  } catch (err) {
    await api('DELETE', `/git/refs/heads/${branch}`).catch(() => {});
    throw err;
  }

  // 게시가 끝나면 성공이든 실패든 임시 브랜치가 지워집니다.
  const until = Date.now() + 15 * 60e3;
  while (Date.now() < until) {
    await sleep(4000);
    try {
      if (await exists(`/git/ref/heads/${branch}`)) continue;
      if (await exists(`/releases/tags/${encodeURIComponent(tag)}`)) return;
    } catch (err) {
      if (err.status === 0 || err.status >= 500) continue; // 잠깐 끊긴 연결은 다시 확인합니다.
      throw err;
    }
    throw new Error('GitHub에서 게시하지 못했어요. 다시 올려 주세요.');
  }
  throw new Error('게시가 오래 걸리고 있어요. 잠시 후 새로고침해서 목록을 확인해 주세요.');
}

$('upForm').onsubmit = async e => {
  e.preventDefault();
  const name = $('name').value.trim(), ver = $('ver').value.trim();
  if (!slug(name) || !slug(ver)) return say('앱 이름과 버전에 글자나 숫자를 넣어 주세요.', true);
  if (!picked.length) return say('올릴 파일을 골라 주세요.', true);
  if (picked.some(f => !f.size)) return say('빈 파일은 올릴 수 없어요.', true);
  if (picked.reduce((n, f) => n + f.size, 0) > MAX) return say('한 번에 500MB까지 올릴 수 있어요.', true);
  busy = true;
  $('fields').disabled = true;
  $('prog').hidden = false;
  $('bar').value = 0;
  say('준비하는 중…');
  try {
    await upload(name, ver, $('notes').value.trim(), [...picked], $('replace').checked);
    let iconError = '';
    if (newIcon) await setIcon(name, newIcon).catch(err => { iconError = ` 아이콘은 넣지 못했어요: ${err.message}`; });
    newIcon = null;
    picked = [];
    drawPicked();
    $('upForm').reset();
    say('');
    await load();
    if (view.page === 'upload') go('app', name);
    snack(`${name} ${ver} 버전을 올렸어요. 다운로드 화면에도 나타나요.${iconError}`);
  } catch (err) {
    say(err.message, true);
  } finally {
    busy = false;
    $('fields').disabled = false;
    $('prog').hidden = true;
  }
};
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

// admin.html?name=앱이름&ver=1.0&notes=바뀐점 으로 열면 업로드 화면을 채워 둡니다. 올리는 것은 사람이 직접 합니다.
const fill = new URLSearchParams(location.search);
if (fill.has('name')) {
  $('name').value = fill.get('name').slice(0, 80);
  $('ver').value = (fill.get('ver') || '').slice(0, 40);
  $('notes').value = fill.get('notes') || '';
  view = { page: 'upload' };
  history.replaceState(view, '', location.pathname);
}

// 열어 둔 화면이나 브라우저에 저장된 화면이 옛것이면 새 화면으로 바꿉니다. 쓰던 내용이 있으면 건드리지 않습니다.
const FRESH_KEY = 'selfmarket-admin-fresh';
async function checkFresh() {
  try {
    const res = await fetch(location.pathname, { cache: 'no-store' });
    if (!res.ok) return;
    const now = (await res.text()).match(/admin\.js\?v=\d+/)?.[0];
    if (!now || document.querySelector(`script[src="${now}"]`)) return;
    const writing = busy || newIcon || picked.length || $('name').value || $('ver').value || $('notes').value || document.querySelector('dialog[open]');
    if (writing || sessionStorage.getItem(FRESH_KEY) === now) return snack('관리자 화면이 새로 바뀌었어요. 새로고침해 주세요.');
    sessionStorage.setItem(FRESH_KEY, now); // 새 화면을 못 받아도 끝없이 새로고침하지 않게 합니다.
    location.reload();
  } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkFresh(); });
checkFresh();

show(!!token);
if (token) {
  draw();
  load();
}
