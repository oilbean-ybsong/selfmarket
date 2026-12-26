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
  name: 'selfmarket-admin', description: '셀프마켓 관리자 화면 업로드용', target_name: owner, expires_in: '366', contents: 'write',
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
const version = r => r.tag_name.replace(title(r).replace(/\s+/g, '-') + '-', '');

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
  $('top').hidden = $('app').hidden = !loggedIn;
}
function logout(message = '') {
  localStorage.removeItem(KEY);
  sessionStorage.removeItem(KEY);
  token = '';
  releases = [];
  $('list').replaceChildren();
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

/* 목록 */
async function load() {
  $('listMsg').textContent = '불러오는 중…';
  try {
    const all = [];
    for (let page = 1; ; page++) {
      const part = await api('GET', `/releases?per_page=100&page=${page}`);
      all.push(...part);
      if (part.length < 100) break;
    }
    releases = all.filter(r => !r.draft).sort((a, b) => when(b).localeCompare(when(a)));
    render();
  } catch (err) {
    if (err.status === 401) return logout(err.message);
    $('listMsg').textContent = err.message;
  }
}

async function copy(b, url) {
  try {
    if (window.SelfMarketApp) window.SelfMarketApp.copy(url);
    else await navigator.clipboard.writeText(url);
    b.textContent = '복사됨';
    setTimeout(() => b.textContent = '링크 복사', 1800);
  } catch { prompt('이 링크를 복사하세요', url); }
}

function render() {
  const apps = Map.groupBy ? Map.groupBy(releases, title)
    : releases.reduce((m, r) => m.set(title(r), [...(m.get(title(r)) || []), r]), new Map());
  $('names').replaceChildren(...[...apps.keys()].map(n => { const o = el('option'); o.value = n; return o; }));
  $('listMsg').textContent = apps.size ? '' : '아직 올린 앱이 없어요. 첫 파일을 올려 보세요.';
  $('list').replaceChildren(...[...apps].map(([name, versions]) => {
    const card = el('article', 'card'), head = el('div', 'head'), left = el('div');
    const downloads = versions.flatMap(r => r.assets).reduce((n, a) => n + a.download_count, 0);
    left.append(el('h3', '', name), el('div', 'sub', `버전 ${versions.length}개 · 다운로드 ${downloads.toLocaleString('ko-KR')}회`));
    head.append(left, button('새 버전 올리기', '', () => {
      if (busy) return;
      $('name').value = name;
      $('upForm').scrollIntoView({ block: 'center' });
      $('ver').focus();
    }));
    card.append(head, ...versions.map(versionRow));
    return card;
  }));
}

function versionRow(r) {
  const row = el('div', 'ver'), head = el('div', 'vh'), info = el('div'), actions = el('div');
  info.append(el('b', '', version(r)), ' ', el('span', 'sub', date(when(r))));
  actions.append(button('수정', 's', () => openEdit(r)), button('삭제', 't', () => openDelete(r)));
  head.append(info, actions);
  row.append(head);
  if (r.body && r.body.trim()) row.append(el('p', 'notes', r.body.trim()));
  r.assets.forEach(a => {
    const file = el('div', 'file'), text = el('div');
    text.append(el('div', '', a.label || a.name), el('div', 'sub', `${size(a.size)} · 다운로드 ${a.download_count.toLocaleString('ko-KR')}회`));
    const link = button('링크 복사', '', () => copy(link, a.browser_download_url));
    file.append(text, link);
    row.append(file);
  });
  return row;
}

/* 수정, 삭제 */
let target;
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
function openEdit(r) {
  target = r;
  $('eName').value = title(r);
  $('eNotes').value = r.body || '';
  $('editErr').textContent = '';
  $('edit').showModal();
}
function openDelete(r) {
  target = r;
  $('delText').textContent = `${title(r)} ${version(r)}의 파일과 다운로드 링크가 사라져요. 되돌릴 수 없어요.`;
  $('delErr').textContent = '';
  $('del').showModal();
}
async function submitDialog(e, dialog, errorId, work) {
  e.preventDefault();
  e.submitter.disabled = true;
  try {
    await work();
    $(dialog).close();
    await load();
  } catch (err) {
    $(errorId).textContent = err.message;
  } finally {
    e.submitter.disabled = false;
  }
}
$('editForm').onsubmit = e => submitDialog(e, 'edit', 'editErr', () =>
  api('PATCH', `/releases/${target.id}`, { name: $('eName').value.trim(), body: $('eNotes').value }));
$('delForm').onsubmit = e => submitDialog(e, 'del', 'delErr', async () => {
  await api('DELETE', `/releases/${target.id}`);
  // 태그가 남으면 같은 버전을 다시 올릴 수 없습니다. 이미 없으면 넘어갑니다.
  await api('DELETE', `/git/refs/tags/${encodeURIComponent(target.tag_name)}`).catch(() => {});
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
    li.append(el('span', '', `${f.name} (${size(f.size)})`), button('빼기', 't', () => { picked.splice(i, 1); drawPicked(); }));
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

async function upload(name, ver, notes, files) {
  const tag = `${slug(name)}-${slug(ver)}`;
  if (await exists(`/git/ref/tags/${encodeURIComponent(tag)}`)) throw new Error('이미 올린 버전이에요. 버전을 바꾸거나 기존 버전을 먼저 삭제해 주세요.');

  const total = files.reduce((n, f) => n + f.size, 0);
  const names = safeNames(files, ver);
  const tree = [], manifest = { tag, title: name, notes, files: [] };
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
    await upload(name, ver, $('notes').value.trim(), [...picked]);
    picked = [];
    drawPicked();
    $('upForm').reset();
    say(`${name} ${ver}을(를) 올렸어요. 다운로드 화면에도 나타나요.`);
    await load();
  } catch (err) {
    say(err.message, true);
  } finally {
    busy = false;
    $('fields').disabled = false;
    $('prog').hidden = true;
  }
};
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

show(!!token);
if (token) load();
