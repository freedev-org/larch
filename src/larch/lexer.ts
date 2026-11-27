import { Larch, Module, Token, TokenType } from '../types.js'
import * as rbuf from '../rbuf.js'

const KEYWORDS = new Set([
    'doc',
    'comp',
    'use',
    'type',
    'when',
    'req',
    'import',
    'trait',
])

const OPERATORS = new Set([
    'and',
    'or',
])

const IDENTIFIER_CHARACTER = /^[\p{L}\p{N}_-]$/u
const WHITESPACE_CHARACTER = /^\s$/u

export function larch_lexer(larch: Larch, module: Module): boolean {
    let line = 1
    let column = 1
    let previous_was_carriage_return = false
    let has_errors = false

    function consume(): string | null {
        const character = rbuf.char(module.file)

        if (character === null) {
            return null
        }

        if (character === '\r') {
            line++
            column = 1
            previous_was_carriage_return = true
        } else if (character === '\n') {
            if (!previous_was_carriage_return) {
                line++
            }
            column = 1
            previous_was_carriage_return = false
        } else {
            column++
            previous_was_carriage_return = false
        }

        return character
    }

    function add_token(type: TokenType, lexeme: string, token_line: number, token_column: number): void {
        const token: Token = {
            type,
            lexeme,
            line: token_line,
            column: token_column,
            file: module.path,
        }

        module.tokens.push(token)
    }

    function add_error(error: string, lexeme: string, token_line: number, token_column: number): void {
        const token: Token = {
            type: TokenType.Unknown,
            lexeme,
            line: token_line,
            column: token_column,
            file: module.path,
        }

        larch.errors.push({
            first: token,
            last: null,
            error,
        })
        has_errors = true
    }

    while (true) {
        const character = rbuf.peek(module.file)

        if (character === null) {
            break
        }

        if (WHITESPACE_CHARACTER.test(character)) {
            consume()
            continue
        }

        const token_line = line
        const token_column = column

        // A comment starts with # and continues up to (but not including)
        // the next line break. The newline is consumed by the whitespace
        // handling on the next iteration so line/column tracking stays
        // consistent for LF, CRLF and CR files.
        if (character === '#') {
            while (true) {
                const next = rbuf.peek(module.file)

                if (next === null || next === '\n' || next === '\r') {
                    break
                }

                consume()
            }

            continue
        }

        if (character === '`') {
            let lexeme = consume()!
            let closed = false

            while (true) {
                const next = rbuf.peek(module.file)

                if (next === null) {
                    break
                }

                const consumed = consume()!
                lexeme += consumed

                // A backslash escapes only the string delimiter itself.
                if (consumed === '\\' && rbuf.peek(module.file) === '`') {
                    lexeme += consume()!
                    continue
                }

                if (consumed === '`') {
                    closed = true
                    break
                }
            }

            if (closed) {
                add_token(TokenType.String, lexeme, token_line, token_column)
            } else {
                add_error('Unterminated string literal.', lexeme, token_line, token_column)
            }

            continue
        }

        if (IDENTIFIER_CHARACTER.test(character)) {
            let lexeme = ''

            while (true) {
                const next = rbuf.peek(module.file)

                if (next === null || !IDENTIFIER_CHARACTER.test(next)) {
                    break
                }

                lexeme += consume()!
            }

            if (KEYWORDS.has(lexeme)) {
                add_token(TokenType.Keyword, lexeme, token_line, token_column)
            } else if (OPERATORS.has(lexeme)) {
                add_token(TokenType.Operator, lexeme, token_line, token_column)
            } else {
                add_token(TokenType.Identifier, lexeme, token_line, token_column)
            }

            continue
        }

        let special_token: TokenType | null = null

        switch (character) {
            case '{':
                special_token = TokenType.OpenBrace
                break
            case '}':
                special_token = TokenType.CloseBrace
                break
            case ':':
                special_token = TokenType.Colon
                break
            case '.':
                special_token = TokenType.Point
                break
        }

        if (special_token !== null) {
            add_token(special_token, consume()!, token_line, token_column)
            continue
        }

        add_error(`Unexpected character ${JSON.stringify(character)}.`, consume()!, token_line, token_column)
    }

    return !has_errors
}
