import * as monaco from 'monaco-editor'

export const DAFNY_LANGUAGE_ID = 'dafny'

export function registerDafnyLanguage(): void {
  if (monaco.languages.getLanguages().some((lang) => lang.id === DAFNY_LANGUAGE_ID)) {
    return
  }

  monaco.languages.register({ id: DAFNY_LANGUAGE_ID, extensions: ['.dfy'] })

  monaco.languages.setLanguageConfiguration(DAFNY_LANGUAGE_ID, {
    comments: {
      lineComment: '//',
      blockComment: ['/*', '*/'],
    },
    brackets: [
      ['{', '}'],
      ['[', ']'],
      ['(', ')'],
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
      { open: '/*', close: '*/' },
    ],
    surroundingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '(', close: ')' },
      { open: '"', close: '"' },
      { open: "'", close: "'" },
    ],
    indentationRules: {
      increaseIndentPattern: /\{[^}"']*$/,
      decreaseIndentPattern: /^\s*\}/,
    },
  })

  monaco.languages.setMonarchTokensProvider(DAFNY_LANGUAGE_ID, {
    defaultToken: '',
    tokenPostfix: '.dfy',
    keywords: [
      'abstract', 'allocated', 'as', 'assert', 'assume', 'bool', 'break', 'by',
      'calc', 'case', 'char', 'class', 'codatatype', 'const', 'constructor',
      'continue', 'datatype', 'decreases', 'else', 'ensures', 'exists', 'expect',
      'export', 'extends', 'false', 'for', 'forall', 'fresh', 'function', 'ghost',
      'if', 'imap', 'import', 'in', 'include', 'int', 'invariant', 'is', 'iset',
      'iterator', 'label', 'lemma', 'map', 'match', 'method', 'modifies', 'modify',
      'module', 'multiset', 'nameonly', 'nat', 'new', 'newtype', 'null', 'object',
      'old', 'opened', 'ORDINAL', 'predicate', 'print', 'provides', 'reads', 'real',
      'refines', 'requires', 'return', 'returns', 'reveal', 'reveals', 'seq', 'set',
      'static', 'string', 'subset', 'then', 'this', 'trait', 'true', 'twostate',
      'type', 'unchanged', 'var', 'while', 'witness', 'yield', 'yields',
    ],
    specKeywords: [
      'requires', 'ensures', 'invariant', 'decreases', 'modifies', 'reads',
      'assert', 'assume', 'calc', 'lemma', 'ghost', 'forall', 'exists', 'old', 'fresh',
    ],
    typeKeywords: [
      'bool', 'char', 'int', 'nat', 'real', 'string', 'ORDINAL', 'object',
      'seq', 'set', 'iset', 'multiset', 'map', 'imap', 'array',
    ],
    operators: [
      ':=', '==', '!=', '<=', '>=', '<==>', '==>', '<==', '&&', '||', '!',
      '+', '-', '*', '/', '%', '<', '>', '::', '..', '|', '&', '^', '<<', '>>',
    ],
    symbols: /[=><!~?:&|+\-*\/\^%]+/,
    escapes: /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{1,4}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/,
    tokenizer: {
      root: [
        [/[a-zA-Z_][\w'?]*/, {
          cases: {
            '@specKeywords': 'keyword.control',
            '@typeKeywords': 'type',
            '@keywords': 'keyword',
            '@default': 'identifier',
          },
        }],
        { include: '@whitespace' },
        [/[{}()\[\]]/, '@brackets'],
        [/@symbols/, {
          cases: {
            '@operators': 'operator',
            '@default': '',
          },
        }],
        [/\d*\.\d+([eE][\-+]?\d+)?/, 'number.float'],
        [/0x[0-9a-fA-F_]+/, 'number.hex'],
        [/\d[\d_]*/, 'number'],
        [/[;,.]/, 'delimiter'],
        [/"([^"\\]|\\.)*$/, 'string.invalid'],
        [/"/, { token: 'string.quote', bracket: '@open', next: '@string' }],
        [/'[^\\']'/, 'string'],
        [/(')(@escapes)(')/, ['string', 'string.escape', 'string']],
        [/'/, 'string.invalid'],
      ],
      comment: [
        [/[^\/*]+/, 'comment'],
        [/\/\*/, 'comment', '@push'],
        [/\*\//, 'comment', '@pop'],
        [/[\/*]/, 'comment'],
      ],
      string: [
        [/[^\\"]+/, 'string'],
        [/@escapes/, 'string.escape'],
        [/\\./, 'string.invalid'],
        [/"/, { token: 'string.quote', bracket: '@close', next: '@pop' }],
      ],
      whitespace: [
        [/[ \t\r\n]+/, 'white'],
        [/\/\*/, 'comment', '@comment'],
        [/\/\/.*$/, 'comment'],
      ],
    },
  })
}
