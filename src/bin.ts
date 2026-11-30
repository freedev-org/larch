#!/usr/bin/env node

import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import { larch_compile, larch_run } from './larch.js'
import { start_doc_mode } from './doc.js'
import { LarchError, Token } from './types.js'

interface CliOptions {
    module: string | null
    include_paths: string[]
    verbose: boolean
    quiet: boolean
    color: boolean
    doc: boolean
    help: boolean
    version: boolean
}

interface ParseArgumentsResult {
    options: CliOptions
    error?: string
}

interface SourceRange {
    start_line: number
    end_line: number
    start_column: number
    end_column: number
}

const ANSI = {
    reset: '\u001b[0m',
    bold: '\u001b[1m',
    dim: '\u001b[2m',
    red: '\u001b[31m',
    bright_red: '\u001b[91m',
    cyan: '\u001b[36m',
    yellow: '\u001b[33m',
    green: '\u001b[32m',
}

const HELP = `Usage: larch [options] <module>

Compile and validate a Larch architecture description.

Options:
  -h, --help                 Show this help and exit
  -V, --version              Show version information and exit
  -v, --verbose              Show compilation and module details
  -q, --quiet                Suppress success output
  -C, --no-color             Disable colored terminal output
      --doc                  Open the interactive architecture documentation browser
  -I, --include-path PATH    Add a module search path (may be repeated)
      --                     End option parsing

The module may be a .larch file path or a dotted module name.

Author: Luiz Felipe Silva <silva97@freedev.com.br>
License: MIT
Repository: https://github.com/freedev-org/larch
`

function default_options(): CliOptions {
    return {
        module: null,
        include_paths: [],
        verbose: false,
        quiet: false,
        // Color is on by default. Respect the conventional NO_COLOR opt-out.
        color: process.env.NO_COLOR === undefined || process.env.NO_COLOR === '',
        doc: false,
        help: false,
        version: false,
    }
}

/** Parse POSIX-style short options, grouped flags, long options and `--`. */
export function parse_cli_arguments(args: string[]): ParseArgumentsResult {
    const options = default_options()
    let positional_only = false

    function add_include_path(value: string | undefined): string | undefined {
        if (!value || value.trim() === '') {
            return 'Option --include-path requires a non-empty path.'
        }
        options.include_paths.push(path.resolve(value))
        return undefined
    }

    for (let index = 0; index < args.length; index++) {
        const argument = args[index]

        if (!positional_only && argument === '--') {
            positional_only = true
            continue
        }

        if (!positional_only && argument.startsWith('--')) {
            const separator = argument.indexOf('=')
            const name = separator === -1 ? argument : argument.slice(0, separator)
            const inline_value = separator === -1 ? undefined : argument.slice(separator + 1)

            switch (name) {
                case '--help':
                    if (inline_value !== undefined) return { options, error: 'Option --help does not accept a value.' }
                    options.help = true
                    break
                case '--version':
                    if (inline_value !== undefined) return { options, error: 'Option --version does not accept a value.' }
                    options.version = true
                    break
                case '--verbose':
                    if (inline_value !== undefined) return { options, error: 'Option --verbose does not accept a value.' }
                    options.verbose = true
                    break
                case '--quiet':
                    if (inline_value !== undefined) return { options, error: 'Option --quiet does not accept a value.' }
                    options.quiet = true
                    break
                case '--doc':
                    if (inline_value !== undefined) return { options, error: 'Option --doc does not accept a value.' }
                    options.doc = true
                    break
                case '--no-color':
                    if (inline_value !== undefined) return { options, error: 'Option --no-color does not accept a value.' }
                    options.color = false
                    break
                case '--color':
                    if (inline_value !== undefined) return { options, error: 'Option --color does not accept a value.' }
                    options.color = true
                    break
                case '--include-path':
                case '--include': {
                    let value = inline_value
                    if (value === undefined) {
                        value = args[++index]
                    }
                    const error = add_include_path(value)
                    if (error) return { options, error }
                    break
                }
                default:
                    return { options, error: `Unknown option: ${name}` }
            }
            continue
        }

        if (!positional_only && argument.startsWith('-') && argument !== '-') {
            const flags = argument.slice(1)
            for (let flag_index = 0; flag_index < flags.length; flag_index++) {
                const flag = flags[flag_index]
                switch (flag) {
                    case 'h': options.help = true; break
                    case 'V': options.version = true; break
                    case 'v': options.verbose = true; break
                    case 'q': options.quiet = true; break
                    case 'C': options.color = false; break
                    case 'I': {
                        let value = flags.slice(flag_index + 1)
                        if (value.startsWith('=')) value = value.slice(1)
                        if (!value) value = args[++index] ?? ''
                        const error = add_include_path(value)
                        if (error) return { options, error }
                        // -I consumes the rest of the short-option group.
                        flag_index = flags.length
                        break
                    }
                    default:
                        return { options, error: `Unknown option: -${flag}` }
                }
            }
            continue
        }

        if (options.module !== null) {
            return { options, error: `Unexpected argument: ${argument}` }
        }
        options.module = argument
    }

    if (!options.help && !options.version && options.module === null) {
        return { options, error: 'Missing required <module> argument.' }
    }

    if (options.help || options.version) {
        return { options }
    }

    return { options }
}

function package_version(): string {
    try {
        const current_directory = path.dirname(fileURLToPath(import.meta.url))
        const package_json = JSON.parse(
            fs.readFileSync(path.resolve(current_directory, '../package.json'), 'utf8'),
        ) as { version?: string }
        return package_json.version ?? 'unknown'
    } catch {
        return 'unknown'
    }
}

function resolve_entry_module(input: string, include_paths: string[]): string | null {
    const is_explicit_path = input.includes('/') || input.includes('\\') || path.isAbsolute(input)
    const has_larch_extension = input.toLowerCase().endsWith('.larch')
    const candidates: string[] = []

    // Prefer an explicitly named source file. Otherwise, dotted names are
    // interpreted as module paths (a.b.c -> a/b/c.larch).
    if (has_larch_extension) {
        candidates.push(input)
    } else if (is_explicit_path) {
        candidates.push(`${input}.larch`, input)
    } else {
        candidates.push(`${input}.larch`)
        const parts = input.split('.').filter(Boolean)
        if (parts.length > 1) {
            candidates.push(path.join(...parts.slice(0, -1), `${parts[parts.length - 1]}.larch`))
        }
    }

    for (const candidate of candidates) {
        const search_paths = [process.cwd(), ...include_paths]
        for (const base of search_paths) {
            const absolute = path.resolve(base, candidate)
            try {
                if (fs.statSync(absolute).isFile()) return absolute
            } catch {
                // Try the next candidate/search path.
            }
        }
    }

    return null
}

function colorize(value: string, color: string, enabled: boolean): string {
    return enabled ? `${color}${value}${ANSI.reset}` : value
}

function relative_display_path(file: string): string {
    if (!path.isAbsolute(file)) return file
    const relative = path.relative(process.cwd(), file)
    return relative && !relative.startsWith('..') ? relative : file
}

function source_range(first: Token, last: Token | null): SourceRange {
    const end_token = last ?? first
    const end_parts = end_token.lexeme.split(/\r\n|\r|\n/)
    const end_line = end_token.line + end_parts.length - 1
    const end_column = end_parts.length > 1
        ? Array.from(end_parts[end_parts.length - 1]).length + 1
        : end_token.column + Math.max(1, Array.from(end_token.lexeme).length)

    return {
        start_line: first.line,
        end_line: Math.max(first.line, end_line),
        start_column: Math.max(1, first.column),
        end_column: end_column,
    }
}

function expand_tabs(line: string, tab_width = 4): string {
    let output = ''
    let column = 0
    for (const character of line) {
        if (character === '\t') {
            const spaces = tab_width - (column % tab_width)
            output += ' '.repeat(spaces)
            column += spaces
        } else {
            output += character
            column++
        }
    }
    return output
}

function visual_column(line: string, one_based_column: number, tab_width = 4): number {
    let column = 1
    const characters = Array.from(line).slice(0, Math.max(0, one_based_column - 1))
    for (const character of characters) {
        column += character === '\t' ? tab_width - ((column - 1) % tab_width) : 1
    }
    return column
}

function print_source_excerpt(
    token: Token,
    last: Token | null,
    color: boolean,
    cache: Map<string, string[] | null>,
): void {
    const file = token.file
    if (!file || file.startsWith('<')) return

    let lines = cache.get(file)
    if (lines === undefined) {
        try {
            lines = fs.readFileSync(file, 'utf8').split(/\r\n|\r|\n/)
        } catch {
            lines = null
        }
        cache.set(file, lines)
    }
    if (!lines) return

    const range = source_range(token, last)
    const first_line = Math.max(1, range.start_line)
    const final_line = Math.min(lines.length, range.end_line)
    if (first_line > final_line) return

    let line_numbers: number[] = []
    const total_lines = final_line - first_line + 1
    if (total_lines <= 5) {
        line_numbers = Array.from({ length: total_lines }, (_, offset) => first_line + offset)
    } else {
        line_numbers = [first_line, first_line + 1, final_line - 1, final_line]
    }

    const width = String(final_line).length
    for (let index = 0; index < line_numbers.length; index++) {
        const line_number = line_numbers[index]
        if (index > 0 && line_number > line_numbers[index - 1] + 1) {
            const skipped = line_number - line_numbers[index - 1] - 1
            process.stderr.write(` ${' '.repeat(width)} | ${colorize(`... ${skipped} line(s) omitted ...`, ANSI.dim, color)}\n`)
        }

        const raw_source_line = lines[line_number - 1] ?? ''
        const source_line = expand_tabs(raw_source_line)
        const number = String(line_number).padStart(width, ' ')
        process.stderr.write(` ${colorize(number, ANSI.yellow, color)} | ${source_line}\n`)

        let start_column = 1
        let end_column = 2
        if (line_number === range.start_line) {
            start_column = visual_column(raw_source_line, range.start_column)
        }
        if (range.start_line === range.end_line) {
            end_column = Math.max(
                start_column + 1,
                visual_column(raw_source_line, range.end_column),
            )
        } else if (line_number === range.start_line) {
            end_column = Array.from(source_line).length + 1
        } else if (line_number === range.end_line) {
            end_column = Math.max(2, visual_column(raw_source_line, range.end_column))
        } else {
            end_column = Array.from(source_line).length + 1
        }

        const marker_length = Math.max(1, Math.min(120, end_column - start_column))
        const marker = `${' '.repeat(Math.max(0, start_column - 1))}^${'~'.repeat(marker_length - 1)}`
        process.stderr.write(` ${' '.repeat(width)} | ${colorize(marker, ANSI.bright_red, color)}\n`)
    }

}

function print_diagnostic(
    diagnostic: LarchError,
    color: boolean,
    source_cache: Map<string, string[] | null>,
): void {
    const token = diagnostic.first
    const file = relative_display_path(token.file)
    const location = `${file}:${token.line}:${token.column}`
    const phase = diagnostic.phase ? `:${diagnostic.phase}` : ''
    const prefix = colorize('error', ANSI.bright_red + ANSI.bold, color)
    process.stderr.write(`${prefix}${phase} ${colorize(location, ANSI.cyan, color)}: ${diagnostic.error}\n`)
    print_source_excerpt(token, diagnostic.last, color, source_cache)

    for (const note of diagnostic.notes ?? []) {
        const note_prefix = colorize('note', ANSI.cyan + ANSI.bold, color)
        if (note.token) {
            const related_file = relative_display_path(note.token.file)
            const related_location = `${related_file}:${note.token.line}:${note.token.column}`
            process.stderr.write(`${note_prefix} ${colorize(related_location, ANSI.cyan, color)}: ${note.message}\n`)
            print_source_excerpt(note.token, null, color, source_cache)
            continue
        }

        const message_lines = note.message.split(/\r\n|\r|\n/)
        process.stderr.write(`${note_prefix}: ${message_lines[0]}\n`)
        for (const line of message_lines.slice(1)) {
            process.stderr.write(`      ${line}\n`)
        }
    }
}

function print_plain_error(message: string, color: boolean): void {
    process.stderr.write(`${colorize('larch: error:', ANSI.bright_red + ANSI.bold, color)} ${message}\n`)
}

function verbose(message: string, options: CliOptions): void {
    if (!options.quiet && options.verbose) {
        process.stdout.write(`${colorize('larch:', ANSI.cyan, options.color)} ${message}\n`)
    }
}

/** Run the command-line application and return the process exit status. */
export function main(args: string[] = process.argv.slice(2)): number {
    const parsed = parse_cli_arguments(args)
    const options = parsed.options

    if (parsed.error) {
        print_plain_error(parsed.error, options.color)
        process.stderr.write(`Try 'larch --help' for usage.\n`)
        return 2
    }

    if (options.help) {
        process.stdout.write(HELP)
        return 0
    }

    if (options.version) {
        process.stdout.write(`larch ${package_version()}\n`)
        return 0
    }

    const input = options.module!
    const module_path = resolve_entry_module(input, options.include_paths)
    if (!module_path) {
        print_plain_error(`module '${input}' was not found.`, options.color)
        return 2
    }

    verbose(`Compiling ${relative_display_path(module_path)}...`, options)

    let larch
    try {
        larch = larch_compile(module_path, { include_paths: options.include_paths })
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        print_plain_error(message, options.color)
        return 2
    }

    const compile_error_count = larch.errors.length

    // Documentation browsing uses the parsed declaration model directly. It
    // intentionally does not run semantic validation, so incomplete models
    // can still be explored while their documentation is being authored.
    if (options.doc && compile_error_count === 0) {
        start_doc_mode(larch, { color: options.color })
        return 0
    }

    if (compile_error_count === 0) {
        verbose(
            `Loaded ${Object.keys(larch.modules).length} module(s), ${Object.keys(larch.types).length} type(s), and ${Object.keys(larch.components).length} component(s).`,
            options,
        )
        verbose('Running semantic analysis...', options)
        larch_run(larch)
    }

    const errors = larch.errors
    if (errors.length > 0) {
        const source_cache = new Map<string, string[] | null>()
        for (const diagnostic of errors) {
            print_diagnostic(diagnostic, options.color, source_cache)
        }

        const count = errors.length
        const summary = `${count} error${count === 1 ? '' : 's'} found.`
        process.stderr.write(`${colorize(summary, ANSI.bright_red + ANSI.bold, options.color)}\n`)
        return Math.min(count, 255)
    }

    if (!options.quiet) {
        const message = `No errors found in ${relative_display_path(module_path)}.`
        process.stdout.write(`${colorize('✓', ANSI.green, options.color)} ${message}\n`)
    }

    return 0
}

const current_file = fileURLToPath(import.meta.url)
const invoked_file = process.argv[1] ? path.resolve(process.argv[1]) : ''
let is_entrypoint = current_file === invoked_file

// npm exposes package binaries through symlinks on Unix-like systems.
// Resolve both paths so invoking `larch` through node_modules/.bin works too.
if (!is_entrypoint && invoked_file) {
    try {
        is_entrypoint = fs.realpathSync(current_file) === fs.realpathSync(invoked_file)
    } catch {
        // Keep the direct-path comparison when either path cannot be resolved.
    }
}

if (is_entrypoint) {
    process.exitCode = main()
}
