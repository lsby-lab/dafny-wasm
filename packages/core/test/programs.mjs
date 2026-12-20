export let 正确程序 = [
  'method Count(n: nat) returns (i: int)',
  '  ensures i == n',
  '{',
  '  i := 0;',
  '  while i < n',
  '    invariant 0 <= i <= n',
  '  {',
  '    i := i + 1;',
  '  }',
  '}',
].join('\n')

export let 错误程序 = [
  'method NeedsThree(n: int)',
  '  requires n == 3',
  '{}',
  'method Check() {',
  '  NeedsThree(2);',
  '}',
].join('\n')
