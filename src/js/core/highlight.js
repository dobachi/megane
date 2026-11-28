// highlight.js — 構文強調の分類（NFR-17）。トークンを CSS のクラスにし、色はテーマの色トークンで付ける。
//
// @lezer/highlight の classHighlighter には関数名・マクロ・属性などの区別が無く、
// コードの大半が無色になるので、ここで分類を足す。先に書いたものほど優先される。

import { tagHighlighter, tags as t } from '@lezer/highlight';

export const megaHighlighter = tagHighlighter([
  { tag: t.comment, class: 'tok-comment' },
  {
    tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword],
    class: 'tok-keyword',
  },
  { tag: [t.string, t.character, t.docString], class: 'tok-string' },
  { tag: [t.regexp, t.escape, t.special(t.string)], class: 'tok-string2' },
  { tag: [t.number, t.integer, t.float], class: 'tok-number' },
  { tag: [t.bool, t.null, t.atom], class: 'tok-atom' },
  { tag: [t.self, t.special(t.variableName)], class: 'tok-self' },
  {
    tag: [t.function(t.definition(t.variableName)), t.definition(t.function(t.variableName))],
    class: 'tok-def',
  },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], class: 'tok-function' },
  { tag: [t.macroName], class: 'tok-macro' },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], class: 'tok-def' },
  { tag: [t.className, t.typeName, t.standard(t.typeName)], class: 'tok-type' },
  { tag: [t.namespace], class: 'tok-namespace' },
  { tag: [t.constant(t.variableName), t.constant(t.name)], class: 'tok-constant' },
  { tag: [t.propertyName, t.attributeName], class: 'tok-property' },
  { tag: [t.meta, t.annotation, t.processingInstruction], class: 'tok-meta' },
  { tag: [t.tagName, t.labelName], class: 'tok-tag' },
  { tag: [t.heading], class: 'tok-heading' },
  { tag: [t.link, t.url], class: 'tok-link' },
  { tag: [t.emphasis], class: 'tok-emphasis' },
  { tag: [t.strong], class: 'tok-strong' },
  { tag: [t.inserted], class: 'tok-inserted' },
  { tag: [t.deleted], class: 'tok-deleted' },
  {
    tag: [t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.compareOperator],
    class: 'tok-operator',
  },
  { tag: [t.punctuation, t.bracket, t.separator], class: 'tok-punctuation' },
  { tag: t.invalid, class: 'tok-invalid' },
]);
