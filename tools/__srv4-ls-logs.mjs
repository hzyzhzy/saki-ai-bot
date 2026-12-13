// 把服务器日志目录拉下来：找 latest.log / hs_err / 其他可疑文件
import { makePanel } from '../src/mslx-mcp.js';
import { config } from '../src/config.js';

const p = makePanel(config.mslx);

const ls = async (dir) => {
  const r = await p.call('list_server_files', { server_id: 4, dir_path: dir });
  const t = String(r.text ?? '');
  try {
    const arr = JSON.parse(t.slice(t.indexOf('['), t.lastIndexOf(']') + 1));
    return arr;
  } catch { return []; }
};

for (const dir of ['.', 'logs', 'crash-reports']) {
  const list = await ls(dir);
  console.log(`\n=== ${dir}（${list.length} 项）===`);
  for (const f of list) {
    const nm = String(f.name ?? '');
    if (/hs_err|latest|\.log$|crash/i.test(nm)) {
      console.log(`  ${nm} | ${f.isDir ? 'DIR' : Math.round((f.size || 0) / 1024) + 'KB'} | ${f.lastModified}`);
    }
  }
}
