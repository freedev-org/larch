import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { larch_lexer } from '../dist/larch/lexer.js'
import * as rbuf from '../dist/rbuf.js'
import { TokenType } from '../dist/types.js'

function lex(source) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'larch-lexer-test-'))
    const file_path = path.join(directory, 'input.larch')
    fs.writeFileSync(file_path, source, 'utf8')

    const file = rbuf.open(file_path)
    const module = {
        name: '<test>',
        path: file_path,
        file,
        tokens: [],
        declarations: [],
    }
    const larch = {
        config: { include_paths: [] },
        modules: {},
        components: {},
        types: {},
        documentations: {},
        errors: [],
    }

    try {
        const success = larch_lexer(larch, module)
        return {
            success,
            tokens: module.tokens,
            errors: larch.errors,
        }
    } finally {
        rbuf.close(file)
        fs.rmSync(directory, { recursive: true, force: true })
    }
}

function token_pairs(tokens) {
    return tokens.map(({ type, lexeme }) => ({ type, lexeme }))
}

test('classifies every reserved word as a keyword', () => {
    const words = ['doc', 'comp', 'use', 'type', 'when', 'req', 'import', 'trait']
    const result = lex(words.join(' '))

    assert.equal(result.success, true)
    assert.deepEqual(token_pairs(result.tokens), words.map((lexeme) => ({
        type: TokenType.Keyword,
        lexeme,
    })))
    assert.deepEqual(result.errors, [])
})

test('classifies and/or as operators, not identifiers', () => {
    const result = lex('and or')

    assert.equal(result.success, true)
    assert.deepEqual(token_pairs(result.tokens), [
        { type: TokenType.Operator, lexeme: 'and' },
        { type: TokenType.Operator, lexeme: 'or' },
    ])
})

test('ignores full-line and trailing # comments without producing tokens or errors', () => {
    const result = lex([
        '# this is a full-line comment: @ { not Larch syntax',
        'comp CPU {} # trailing comment: invalid @ token',
        '# comment at end of file',
    ].join('\n'))

    assert.equal(result.success, true)
    assert.deepEqual(token_pairs(result.tokens), [
        { type: TokenType.Keyword, lexeme: 'comp' },
        { type: TokenType.Identifier, lexeme: 'CPU' },
        { type: TokenType.OpenBrace, lexeme: '{' },
        { type: TokenType.CloseBrace, lexeme: '}' },
    ])
    assert.deepEqual(result.tokens.map(({ line, column }) => ({ line, column })), [
        { line: 2, column: 1 },
        { line: 2, column: 6 },
        { line: 2, column: 10 },
        { line: 2, column: 11 },
    ])
    assert.deepEqual(result.errors, [])
})

test('does not interpret # inside single-line or multiline backtick strings as comments', () => {
    const source = [
        'doc `a # remains part of this string`',
        'doc `first line # still string',
        '# second line is also string content` # this part is a comment',
        'comp CPU {}',
    ].join('\n')
    const result = lex(source)

    assert.equal(result.success, true)
    assert.deepEqual(token_pairs(result.tokens), [
        { type: TokenType.Keyword, lexeme: 'doc' },
        { type: TokenType.String, lexeme: '`a # remains part of this string`' },
        { type: TokenType.Keyword, lexeme: 'doc' },
        { type: TokenType.String, lexeme: '`first line # still string\n# second line is also string content`' },
        { type: TokenType.Keyword, lexeme: 'comp' },
        { type: TokenType.Identifier, lexeme: 'CPU' },
        { type: TokenType.OpenBrace, lexeme: '{' },
        { type: TokenType.CloseBrace, lexeme: '}' },
    ])
    assert.deepEqual(result.errors, [])
})

test('ignores CRLF comments and resumes lexing at the correct next line', () => {
    const result = lex('# comment\r\ncomp CPU {} # trailing\r\ntype GPU {}')

    assert.equal(result.success, true)
    assert.deepEqual(result.tokens.filter(({ type }) => type === TokenType.Keyword)
        .map(({ lexeme, line, column }) => ({ lexeme, line, column })), [
        { lexeme: 'comp', line: 2, column: 1 },
        { lexeme: 'type', line: 3, column: 1 },
    ])
    assert.deepEqual(result.errors, [])
})

test('recognizes identifiers containing letters, numbers, underscores and hyphens', () => {
    const identifiers = [
        'token1',
        'tk_dois',
        'token-tr_es',
        'token-quatro',
        'docx',
        'andor',
        'elemento42',
        'ação_2',
    ]
    const result = lex(identifiers.join(' '))

    assert.equal(result.success, true)
    assert.deepEqual(token_pairs(result.tokens), identifiers.map((lexeme) => ({
        type: TokenType.Identifier,
        lexeme,
    })))
})

test('recognizes braces, colon and point as their own token types', () => {
    const result = lex('{ } : .')

    assert.equal(result.success, true)
    assert.deepEqual(token_pairs(result.tokens), [
        { type: TokenType.OpenBrace, lexeme: '{' },
        { type: TokenType.CloseBrace, lexeme: '}' },
        { type: TokenType.Colon, lexeme: ':' },
        { type: TokenType.Point, lexeme: '.' },
    ])
})

test('reads multiline strings and allows an escaped backtick inside them', () => {
    const source = '`linha 1\nlinha 2 \\` continua` `barra \\q continua`'
    const result = lex(source)

    assert.equal(result.success, true)
    assert.deepEqual(token_pairs(result.tokens), [
        { type: TokenType.String, lexeme: '`linha 1\nlinha 2 \\` continua`' },
        { type: TokenType.String, lexeme: '`barra \\q continua`' },
    ])
    assert.deepEqual(result.errors, [])
})

test('does not treat backslash sequences other than backslash-backtick as escapes', () => {
    const result = lex('`a\\nb\\tc`')

    assert.equal(result.success, true)
    assert.equal(result.tokens.length, 1)
    assert.equal(result.tokens[0].type, TokenType.String)
    assert.equal(result.tokens[0].lexeme, '`a\\nb\\tc`')
})

test('tracks token line and column positions across LF and CRLF newlines', () => {
    const result = lex('doc\r\ncomp\nfoo')

    assert.equal(result.success, true)
    assert.deepEqual(result.tokens.map(({ lexeme, line, column }) => ({
        lexeme,
        line,
        column,
    })), [
        { lexeme: 'doc', line: 1, column: 1 },
        { lexeme: 'comp', line: 2, column: 1 },
        { lexeme: 'foo', line: 3, column: 1 },
    ])
})

test('reports an unexpected character and continues lexing', () => {
    const result = lex('valid @ also')

    assert.equal(result.success, false)
    assert.deepEqual(token_pairs(result.tokens), [
        { type: TokenType.Identifier, lexeme: 'valid' },
        { type: TokenType.Identifier, lexeme: 'also' },
    ])
    assert.equal(result.errors.length, 1)
    assert.equal(result.errors[0].error, 'Unexpected character "@".')
    assert.equal(result.errors[0].first.type, TokenType.Unknown)
    assert.equal(result.errors[0].first.lexeme, '@')
    assert.equal(result.errors[0].first.line, 1)
    assert.equal(result.errors[0].first.column, 7)
})

test('reports an unterminated multiline string as an error token', () => {
    const source = '`string sem fechamento\ncontinua'
    const result = lex(source)

    assert.equal(result.success, false)
    assert.deepEqual(result.tokens, [])
    assert.equal(result.errors.length, 1)
    assert.equal(result.errors[0].error, 'Unterminated string literal.')
    assert.equal(result.errors[0].first.type, TokenType.Unknown)
    assert.equal(result.errors[0].first.lexeme, source)
    assert.equal(result.errors[0].first.line, 1)
    assert.equal(result.errors[0].first.column, 1)
})

test('accepts an empty file and whitespace-only input', () => {
    for (const source of ['', ' \t\r\n  ']) {
        const result = lex(source)
        assert.equal(result.success, true)
        assert.deepEqual(result.tokens, [])
        assert.deepEqual(result.errors, [])
    }
})

test('handles UTF-8 characters split across the internal buffer boundary', () => {
    const first_identifier = `${'a'.repeat(4095)}é`
    const result = lex(`${first_identifier} token`)

    assert.equal(result.success, true)
    assert.deepEqual(result.tokens.map(({ lexeme, line, column }) => ({
        lexeme,
        line,
        column,
    })), [
        { lexeme: first_identifier, line: 1, column: 1 },
        { lexeme: 'token', line: 1, column: 4098 },
    ])
})

test('handles an escaped string delimiter split across the internal buffer boundary', () => {
    const source = '`' + 'a'.repeat(4094) + '\\' + '`' + 'z`'
    const result = lex(source)

    assert.equal(result.success, true)
    assert.equal(result.tokens.length, 1)
    assert.equal(result.tokens[0].type, TokenType.String)
    assert.equal(result.tokens[0].lexeme, source)
})
