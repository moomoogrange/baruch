// 법령에 딸린 별지 서식·별표의 원본 파일을 국가법령정보센터(law.go.kr)에서 찾아 그대로 내려준다.
// GET /form?law=초지법 시행규칙&no=7[&type=pdf]   인증키 없음. 저장하지 않는다.
// 부를 때마다 지금 시행 중인 서식을 다시 찾는다. skills/office-doc/scripts/forms.py와 같은 순서다.
const BASE = 'https://www.law.go.kr';
const UA = { 'User-Agent': 'Mozilla/5.0 (baruch)' };
const nfc = (s) => String(s || '').normalize('NFC').trim();

async function page(url, form) {
  let err;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { method: form ? 'POST' : 'GET', headers: form ? { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' } : UA, body: form ? new URLSearchParams(form) : undefined, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r;
    } catch (e) { err = e; }
  }
  throw new Error(`국가법령정보센터에 닿지 못했습니다(${err.message}). 잠시 뒤 다시 해 주십시오.`);
}
const pick = (s, id) => (s.match(new RegExp(`id="${id}"[^>]*value="(\\d+)"`)) || [])[1];
const plain = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const pageUrl = (law, key) => `${BASE}/${encodeURIComponent('법령별표서식')}/${encodeURIComponent(`(${law},${key})`)}`;

function parseNo(text) {
  const t = nfc(text).replace(/\s/g, '');
  const m = t.match(/(\d+)(?:호)?(?:의(\d+))?/);
  if (!m) throw new Error(`서식 번호를 읽지 못했습니다: ${text}`);
  return { kind: t.includes('별표') ? '별표' : '서식', no: +m[1], br: +(m[2] || 0) };
}
const label = (r) => (r.kind === '서식' ? `별지 제${r.no}호${r.br ? `의${r.br}` : ''}서식` : `별표 ${r.no}${r.br ? `의${r.br}` : ''}`);
const shortNo = (r) => `${r.kind === '별표' ? '별표' : ''}${r.no}${r.br ? `의${r.br}` : ''}`;

async function catalog(lawName) {
  const law = nfc(lawName);
  let byl, lsi;
  for (const key of ['', '서식1']) {
    const s = await (await page(pageUrl(law, key))).text();
    byl = pick(s, 'bylSeq'); lsi = pick(s, 'lsiSeq');
    if (byl && lsi) break;
  }
  if (!byl || !lsi) throw new Error(`'${law}'에서 서식을 찾지 못했습니다. 법령 이름을 띄어쓰기까지 그대로 넣었는지, 시행규칙인지 시행령인지 보십시오.`);
  const s = await (await page(`${BASE}/LSW/lsBylInfoR.do`, { bylSeq: byl, lsiSeq: lsi })).text();
  const head = s.match(/ast_tit">([^<]*)<br \/>\s*<span class="c1">([^<]*)/);
  const rows = [];
  for (const m of s.matchAll(/<option value="([^"]+)"[^>]*>([^<]*)<\/option>/g)) {
    const p = m[1].split(',');
    if (p.length < 5) continue;
    rows.push({ byl: p[0], kind: p[3].endsWith('2') ? '서식' : '별표', no: +p[1], br: +p[2], ef: p[4], name: plain(m[2]).replace(/^\[[^\]]*\]\s*/, '').trim() });
  }
  return { law, lsi, title: head ? `${head[1].trim()} ${head[2].trim()}` : law, rows: rows.filter((r) => !r.name.slice(0, 4).includes('삭제')) };
}

async function find(lawName, noText) {
  const want = parseNo(noText);
  const c = await catalog(lawName);
  const row = c.rows.find((r) => r.kind === want.kind && r.no === want.no && r.br === want.br);
  if (!row) throw new Error(`${c.title}에 ${label(want)}이 없습니다.`);
  const pad = (n, w) => String(n).padStart(w, '0');
  const s = await (await page(`${BASE}/LSW/lsBylContentsInfoR.do`, { bylSeq: row.byl, lsiSeq: c.lsi, bylNo: pad(row.no, 4), bylBrNo: pad(row.br, 2), bylEfYd: row.ef })).text();
  return { ...c, row, hwp: pick(s, 'hanFlSeq'), pdf: pick(s, 'pdfFlSeq') };
}

async function handler(req, res) {
  const q = req.query || {};
  const law = nfc([].concat(q.law)[0]); const no = nfc([].concat(q.no)[0]);
  if (!law || !no || law.length > 120 || no.length > 20) return res.status(400).send('law(법령 이름)와 no(서식 번호)를 넣어 주십시오.');
  res.setHeader('Access-Control-Allow-Origin', '*');
  try {
    const f = await find(law, no);
    const seq = q.type === 'pdf' ? f.pdf || f.hwp : f.hwp || f.pdf;
    if (!seq) throw new Error('이 서식은 받을 파일이 없습니다.');
    const data = Buffer.from(await (await page(`${BASE}/LSW/flDownload.do?flSeq=${seq}`)).arrayBuffer());
    const ext = data.subarray(0, 5).toString() === '%PDF-' ? 'pdf' : data.subarray(0, 2).toString() === 'PK' ? 'hwpx' : data.readUInt32BE(0) === 0xd0cf11e0 ? 'hwp' : '';
    if (!ext) throw new Error('받은 것이 서식 파일이 아닙니다.');
    const name = `${f.law} ${label(f.row)} ${f.row.name}`.replace(/[\\/:*?"<>|\r\n]/g, ' ').slice(0, 90).trim();
    res.setHeader('Content-Type', ext === 'pdf' ? 'application/pdf' : 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="form.${ext}"; filename*=UTF-8''${encodeURIComponent(`${name}.${ext}`).replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`);
    res.setHeader('Cache-Control', 'public, s-maxage=3600');
    return res.status(200).send(data);
  } catch (e) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(502).send(`${e.message}\n\n국가법령정보센터에서 직접 받기: ${pageUrl(law, `서식${no.replace(/^서식/, '')}`)}`);
  }
}
module.exports = handler;
Object.assign(module.exports, { catalog, find, label, shortNo, pageUrl });
