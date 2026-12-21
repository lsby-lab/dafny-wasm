import assert from 'node:assert/strict'
import { test } from 'node:test'
import { 引入名称, 文件表 } from '../src/lsp/files.js'

function 引入地址(主地址, 路径) {
  let 文件 = new 文件表(async () => null)
  return 文件.地址(引入名称(文件.名称(主地址), 路径))
}

test('included files keep the way the client writes its addresses', () => {
  for (let 目录 of [
    'file:///C:/Users/RUNNER%7E1/a%20b',
    'file:///c%3A/Users/RUNNER~1/a%20b',
    'file:///home/me/%E8%AF%AD',
    'file://server/share',
    'vscode-remote://ssh-remote%2Bhost/home/me',
  ]) {
    assert.equal(引入地址(目录 + '/src/Main.dfy', 'Lib/T 1.dfy'), 目录 + '/src/Lib/T%201.dfy')
    assert.equal(引入地址(目录 + '/src/Main.dfy', '../Base.dfy'), 目录 + '/Base.dfy')
  }
  assert.equal(引入地址('file:///C:/a/Main.dfy', 'C:\\b\\Lib.dfy'), 'file:///C:/b/Lib.dfy')
  assert.equal(引入地址('file:///C:/a/Main.dfy', 'D:/b/Lib.dfy'), 'file:///d%3A/b/Lib.dfy')
  assert.equal(引入地址('untitled:/Main.dfy', 'Lib.dfy'), 'untitled:/Lib.dfy')
})

test('addresses written differently are the same file', () => {
  let 文件 = new 文件表(async () => null)
  assert.equal(文件.名称('file:///C:/a%20b/M.dfy'), 文件.名称('file:///c%3A/a%20b/M.dfy'))
})
