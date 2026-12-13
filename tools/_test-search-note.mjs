#!/usr/bin/env node
/** 直接复现「搜完写笔记」那段，看它到底抛不抛错（不依赖她再搜一次） */
const q = '__self_test_search__'

const run = async () => {
  const searchMod = await import('../src/search.js')
  const { appendRaw, listEntries, forget } = await import('../src/learned.js')
  const { alignTopic } = await import('../src/memory-topic.js')

  console.log('① 真搜一次…')
  const results = await searchMod.searchSmart(q, { limit: 3 })
  console.log('   结果条数:', Array.isArray(results) ? results.length : results)

  const 搜到的 = searchMod.searchBlock(q, results)
  console.log('   searchBlock 长度:', String(搜到的).length)

  console.log('② 压缩正文…')
  const 正文 = String(搜到的).replace(/\s+/g, ' ').trim().slice(0, 300)
  console.log('   正文长度:', 正文.length, '｜开头:', 正文.slice(0, 50))

  console.log('③ 同义合并（alignTopic）…')
  const day = new Date().toLocaleDateString('sv-SE')
  const want = `搜索·${q}`.slice(0, 50)
  let title = want
  try {
    const pool = (listEntries() ?? [])
      .map((e) => ({ title: String(e.title ?? ''), body: String(e.body ?? '') }))
      .filter((e) => e.title.startsWith('搜索·'))
    console.log('   已有搜索笔记:', pool.length, '条')
    const al = await alignTopic(want, pool)
    console.log('   alignTopic 返回:', JSON.stringify(al))
    if (al && al.matched) title = al.title
  } catch (e) {
    console.error('   ✗ alignTopic 抛错:', e.message)
    throw e
  }

  console.log('④ appendRaw…')
  const r = appendRaw(title, 正文, { by: '工具', groupId: '', date: day })
  console.log('   返回:', JSON.stringify(r))

  console.log('⑤ 清理…')
  try {
    forget(title)
    console.log('   已删「' + title + '」')
  } catch (e) {
    console.error('   删不掉:', e.message)
  }
}

run().catch((e) => {
  console.error('✗ 整段抛错:', e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n') : e)
  process.exitCode = 1
})
