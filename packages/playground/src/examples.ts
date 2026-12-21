export type DafnyExample = {
  id: string
  title: string
  description: string
  code: string
  /** 主文件以外的文件，按路径。 */
  files?: Record<string, string>
}

export const DAFNY_EXAMPLES: DafnyExample[] = [
  {
    id: 'sum-main',
    title: '循环不变式与运行 (Sum)',
    description: '验证 1..n 求和的循环不变式，并可通过「编译运行」执行 Main() 输出结果。',
    code: `function GaussSum(n: nat): nat {
  n * (n + 1) / 2
}

method SumTo(n: nat) returns (total: nat)
  ensures total == GaussSum(n)
{
  total := 0;
  var i := 0;
  while i < n
    invariant 0 <= i <= n
    invariant total == i * (i + 1) / 2
  {
    i := i + 1;
    total := total + i;
  }
}

method Main() {
  var s := SumTo(10);
  print "SumTo(10) = ", s, "\\n";
  var s100 := SumTo(100);
  print "SumTo(100) = ", s100, "\\n";
}
`,
  },
  {
    id: 'binary-search',
    title: '二分查找 (Binary Search)',
    description: '经典形式化验证：证明有序数组二分查找不会越界，且返回值满足后置条件。',
    code: `predicate Sorted(a: array<int>)
  reads a
{
  forall j, k :: 0 <= j < k < a.Length ==> a[j] <= a[k]
}

method BinarySearch(a: array<int>, key: int) returns (index: int)
  requires Sorted(a)
  ensures 0 <= index ==> index < a.Length && a[index] == key
  ensures index < 0 ==> forall k :: 0 <= k < a.Length ==> a[k] != key
{
  var low, high := 0, a.Length;
  while low < high
    invariant 0 <= low <= high <= a.Length
    invariant forall i :: 0 <= i < a.Length && !(low <= i < high) ==> a[i] != key
  {
    var mid := (low + high) / 2;
    if a[mid] < key {
      low := mid + 1;
    } else if key < a[mid] {
      high := mid;
    } else {
      return mid;
    }
  }
  return -1;
}

method Main() {
  var arr := new int[5][1, 3, 5, 7, 9];
  var idx := BinarySearch(arr, 7);
  print "Found 7 at index: ", idx, "\\n";
  var missing := BinarySearch(arr, 4);
  print "Search 4 result: ", missing, "\\n";
}
`,
  },
  {
    id: 'counterexample',
    title: '反例演示 (Precondition Failure)',
    description: '故意触发验证失败，观察编辑器错误高亮与 Z3 返回的结构化反例状态。',
    code: `method ClampPositive(x: int) returns (y: int)
  requires x >= 0
  ensures y >= 10
{
  if x < 10 {
    y := x + 5; // 当 x < 5 时无法满足 y >= 10
  } else {
    y := x;
  }
}

method Check() {
  var r := ClampPositive(3);
  assert r >= 10;
}
`,
  },
  {
    id: 'fibonacci-lemma',
    title: '递归与引理 (Fibonacci Lemma)',
    description: '使用 function、lemma 与 induction 证明斐波那契数列的单调性。',
    code: `function Fib(n: nat): nat
  decreases n
{
  if n < 2 then n else Fib(n - 1) + Fib(n - 2)
}

lemma FibMonotonic(n: nat)
  ensures Fib(n) <= Fib(n + 1)
  decreases n
{
  if n >= 2 {
    FibMonotonic(n - 1);
    FibMonotonic(n - 2);
  }
}

method Main() {
  var i := 0;
  while i <= 10
    invariant 0 <= i <= 11
  {
    print "Fib(", i, ") = ", Fib(i), "\\n";
    i := i + 1;
  }
}
`,
  },
  {
    id: 'datatype-expr',
    title: '代数数据类型 (Expr Eval)',
    description: '定义表达式 AST 与求值函数，证明常量折叠保持语义不变。',
    code: `datatype Expr =
  | Lit(val: int)
  | Add(left: Expr, right: Expr)

function Eval(e: Expr): int {
  match e
  case Lit(v) => v
  case Add(l, r) => Eval(l) + Eval(r)
}

function Simplify(e: Expr): Expr {
  match e
  case Lit(_) => e
  case Add(Lit(a), Lit(b)) => Lit(a + b)
  case Add(l, r) => Add(Simplify(l), Simplify(r))
}

lemma SimplifyPreservesEval(e: Expr)
  ensures Eval(Simplify(e)) == Eval(e)
{
  match e
  case Lit(_) =>
  case Add(l, r) =>
    SimplifyPreservesEval(l);
    SimplifyPreservesEval(r);
}

method Main() {
  var e := Add(Add(Lit(10), Lit(20)), Lit(12));
  var s := Simplify(e);
  SimplifyPreservesEval(e);
  print "Eval(e) = ", Eval(e), ", Eval(Simplify(e)) = ", Eval(s), "\\n";
}
`,
  },
  {
    id: 'multi-file',
    title: '多文件与 include',
    description: '主文件引入 Lib/Tree.dfy；按住 Ctrl 点击名称可以跳转到另一个文件。',
    code: `include "Lib/Tree.dfy"

method Main() {
  var t := Insert(Insert(Leaf, 2), 1);
  assert Size(t) == 2;
  print "Size = ", Size(t), "\\n";
}
`,
    files: {
      'Lib/Tree.dfy': `datatype Tree = Leaf | Node(left: Tree, value: int, right: Tree)

function Size(t: Tree): nat {
  match t
  case Leaf => 0
  case Node(left, _, right) => Size(left) + 1 + Size(right)
}

function Insert(t: Tree, x: int): (r: Tree)
  ensures Size(r) == Size(t) + 1
{
  match t
  case Leaf => Node(Leaf, x, Leaf)
  case Node(left, value, right) =>
    if x < value then Node(Insert(left, x), value, right) else Node(left, value, Insert(right, x))
}
`,
    },
  },
]
