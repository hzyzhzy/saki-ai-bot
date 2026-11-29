/* 临时：把 webui.html 里真的 tankSvg / tankLayers 抽出来跑一遍，出一张预览图验收 3D 效果
 *  用法：node tools/_cap-render.mjs   （先确保 bot 已起、3099 在听）
 *  ⚠️ 用完就删（`tools/_*.mjs` 都是临时脚本） */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const html = fs.readFileSync(path.join(root, 'src/webui.html'), 'utf8');

/* 1) 从页面源码里切出真实的三个函数（不是复制一份，改页面这段预览会跟着变） */
const a = html.indexOf('function tankColor(g)');
const b = html.indexOf('function capTipShow(');
if (a < 0 || b < 0 || b < a) throw new Error('没找到 tankColor / capTipShow 标记');
const src = html.slice(a, b);
const { tankColor, tankLayers, tankSvg, sumTok, tankHighlight } = new Function(
  src + '; return { tankColor: tankColor, tankLayers: tankLayers, tankSvg: tankSvg, sumTok: sumTok, tankHighlight: tankHighlight };'
)();

/* 2) 真数据：走正在跑的 bot */
const url = 'http://127.0.0.1:3099/api/memory/capacity';
const j = await (await fetch(url, { headers: { 'x-saki-account': '10000002' } })).json();
if (!j.ok) throw new Error('API 失败：' + j.error);

const lite = j.lite || {};
const full = j.full || {};
const liteCtx = Number(j.ctxLimit || 0);
const liteTrain = Number(j.ctxTrain || 0);
const fullCtx = Number(j.fullCtxLimit || 0);
const fullModel = String(j.fullCtxModel || '');
const liteIn = Number(lite.peak || 0) > 0 ? Number(lite.peak) : Number(lite.tokens || 0);
const fullIn = Number(full.peak || 0) > 0 ? Number(full.peak) : Number(full.tokens || 0);
const liteMaxOut = Number(lite.maxOut || 0);
const fullMaxOut = Number(full.maxOut || 0);
const liteUse = liteIn + liteMaxOut;
const fullUse = fullIn + fullMaxOut;
const liteLayers = tankLayers(lite.parts, sumTok(lite.parts));
const fullLayers = tankLayers(full.parts, sumTok(full.parts));
const liteFill = liteCtx > 0 ? (liteUse / liteCtx) * 100 : 0;
const fullFill = fullCtx > 0 ? (fullUse / fullCtx) * 100 : 0;
const fmtAt = (s) => {
  const d = new Date(s);
  if (!s || isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/* 3) 结构化自检：装饰层必须 pointer-events="none"，液层必须有 data-i */
const svgLite = tankSvg(liteLayers, liteFill);
const rects = (svgLite.match(/data-i="/g) || []).length;
const pes = (svgLite.match(/pointer-events="none"/g) || []).length;
console.log('[自检] data-i 个数 =', rects, '| pointer-events=none 的装饰层 =', pes);

const pctColor = (p) => (p >= 90 ? '#ff6b6b' : p >= 70 ? '#f0b429' : '#5ad19a');
const dot = (g) => '<span class="dot" style="background:' + tankColor(g) + '"></span>';

const legend = [];
const seen = {};
for (const L of liteLayers.concat(fullLayers)) {
  if (seen[L.kind]) continue;
  seen[L.kind] = 1;
  legend.push('<div>' + dot(L.kind) + L.name + '</div>');
}

const page = `<!doctype html><meta charset="utf-8">
<style>
  body{margin:0;padding:18px 22px;background:#0b1220;color:#e6ecf7;
       font:14px/1.5 system-ui,'Microsoft YaHei',sans-serif}
  h2{font-size:15px;margin:0 0 8px}
  .hint{color:#8fa0bd;font-size:12px;margin:0 0 14px;line-height:1.7}
  .row{display:flex;gap:26px;align-items:flex-start}
  .cell{text-align:center;min-width:190px}
  .pct{font-size:23px;font-weight:900;line-height:1.15;margin-top:2px}
  .title{font-weight:800;font-size:12.5px;margin-top:2px}
  .sub{font-size:11px;color:#8fa0bd;line-height:1.65;margin-top:2px}
  .legend{font-size:12px;color:#8fa0bd;line-height:2.05;min-width:180px;padding-top:8px}
  .dot{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:7px;vertical-align:middle}
</style>
<h2>容量面板 <span class="hint">（提示词吃掉了多少上下文）</span></h2>
<p class="hint">左 = 本地（极简提示词），右 = 全量（知识库）。液层长度 = 该类占整个提示词的比例；
液面总高 = 已用 token 占该套上下文上限的比例。</p>
<div class="row">
  <div class="cell">
    ${svgLite}
    <div class="pct" style="color:${liteCtx > 0 ? pctColor(liteFill) : '#8fa0bd'}">${liteCtx > 0 ? liteFill.toFixed(1) + '%' : '—'}</div>
    <div class="title">本地（极简提示词）</div>
    <div class="sub">最大 ≈ ${Math.round(liteUse).toLocaleString()}${liteCtx > 0 ? ' / ' + liteCtx.toLocaleString() + ' token' : ''}<br>输入 ${Math.round(liteIn).toLocaleString()} + 输出 ${liteMaxOut}<br>峰值 ${fmtAt(lite.peakAt) || '无记录'}<br>${Number(lite.total).toLocaleString()} 字${liteTrain > liteCtx ? '<br><span style="opacity:.8">模型原生 ' + liteTrain.toLocaleString() + '</span>' : ''}</div>
  </div>
  <div class="cell">
    ${tankSvg(fullLayers, fullFill)}
    <div class="pct" style="color:${fullCtx > 0 ? pctColor(fullFill) : '#8fa0bd'}">${fullCtx > 0 ? fullFill.toFixed(1) + '%' : '—'}</div>
    <div class="title">全量（知识库）</div>
    <div class="sub">最大 ≈ ${Math.round(fullUse).toLocaleString()}${fullCtx > 0 ? ' / ' + fullCtx.toLocaleString() + ' token' : ''}<br>输入 ${Math.round(fullIn).toLocaleString()} + 输出 ${fullMaxOut}<br>峰值 ${fmtAt(full.peakAt) || '无记录'}<br>${Number(full.total).toLocaleString()} 字${fullModel ? '<br><span style="opacity:.8">' + fullModel + ' · 上限读自 /v1/models</span>' : ''}</div>
  </div>
  <div class="legend">${legend.join('')}</div>
</div>
<script>
/* 悬停能不能命中液层：在液体区域内取几个点，看 elementFromPoint 拿到谁、有没有 data-i */
window.addEventListener('load', function () {
  var svgs = document.querySelectorAll('svg');
  var out = [];
  svgs.forEach(function (svg, si) {
    var r = svg.getBoundingClientRect();
    /* 罐体在 svg 里 y≈46~274（共 346）⇒ 液面在 0.34~0.79 这一段，取这几点才在液体里 */
    [[0.5, 0.45], [0.5, 0.6], [0.3, 0.55]].forEach(function (p) {
      var el = document.elementFromPoint(r.left + r.width * p[0], r.top + r.height * p[1]);
      out.push('svg' + si + '@' + p[1] + '=' + (el ? el.tagName : 'null') + '/' + (el && el.getAttribute ? (el.getAttribute('data-i') || '-') : '-'));
    });
  });
  document.title = 'HITTEST ' + out.join(' | ');
  tankHighlight(document.querySelectorAll('.cell')[0], 2);
  /* 无头 chrome 的 --dump-dom 这台不好用 ⇒ 直接把结果**写进画面**，截图就能读到 */
  var h = document.querySelector('h2');
  if (h) h.textContent = 'HITTEST ' + out.join(' | ');
});
</script>
`;

const out = path.join(root, 'logs', '_cap-preview.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, page, 'utf8');
console.log('[预览] ' + out);
console.log('[数字] 本地 fill=' + liteFill.toFixed(1) + '% 全量 fill=' + fullFill.toFixed(1) + '%');
console.log('[层] 本地 ' + liteLayers.map((x) => `${x.name} ${x.pct.toFixed(1)}%`).join(' | '));
console.log('[层] 全量 ' + fullLayers.map((x) => `${x.name} ${x.pct.toFixed(1)}%`).join(' | '));
